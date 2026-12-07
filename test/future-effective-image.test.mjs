import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { headerImageTimeline, futureHeaderForDate } from '../scripts/lib/future-image.mjs';

const root=path.resolve(import.meta.dirname,'..');
const backend=fs.readFileSync(path.join(root,'admin/apps-script/Code.gs'),'utf8');
const sync=fs.readFileSync(path.join(root,'scripts/sync-calendar.mjs'),'utf8');

function fixture() {
  const master={
    id:'recurring-master-123',summary:'Weekly community group',
    recurrence:['RRULE:FREQ=WEEKLY;BYDAY=MO','EXDATE;TZID=Europe/London:20270111T100000'],
    start:{dateTime:'2026-10-05T10:00:00+01:00'},end:{dateTime:'2026-10-05T11:00:00+01:00'},
    etag:'master-etag',attachments:[
      {fileId:'original-poster-id',fileUrl:'https://drive.google.com/file/d/original-poster-id/view',
        title:'Original poster',mimeType:'image/jpeg'},
    ],
    extendedProperties:{shared:{woHeaderImageId:'original-poster-id',woCategory:'community',woFeatured:'true'}},
  };
  const selected={
    id:'recurring-instance-14',recurringEventId:master.id,etag:'instance-etag',
    start:{dateTime:'2026-12-14T10:00:00+00:00'},end:{dateTime:'2026-12-14T11:00:00+00:00'},
    originalStartTime:{dateTime:'2026-12-14T10:00:00+00:00'},
  };
  const writes=[];let serial=0;const locks=[];
  const context=vm.createContext({
    Calendar:{
      CalendarList:{get:()=>({accessRole:'writer',summary:'Parish'})},
      Events:{
        get:(calendar,id)=>id===master.id?master:selected,
        patch:(changes,calendar,id,options)=>{
          writes.push({changes,id,options});
          assert.equal(id,master.id,'only master metadata may change');
          assert.equal(changes.recurrence,undefined,'RRULE/EXDATE must not be touched');
          master.attachments=changes.attachments;
          master.extendedProperties.shared=changes.extendedProperties.shared;
          return {id,etag:'new-master-etag'};
        },
      },
    },
    Drive:{
      Files:{create:(meta,blob)=>{
        serial++;
        return {id:'future-photo-000'+serial,name:meta.name,mimeType:meta.mimeType,
          webViewLink:'https://drive.google.com/file/d/future-photo-000'+serial+'/view'};
      }},
      Permissions:{create:()=>({id:'ok'})},
    },
    LockService:{getScriptLock:()=>({tryLock:()=>{locks.push('lock');return true},releaseLock:()=>locks.push('release')})},
    Utilities:{formatDate:(date,zone,fmt)=>{
      const p=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{
        timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
        hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date).map(x=>[x.type,x.value]));
      if(fmt==='yyyy-MM-dd')return [p.year,p.month,p.day].join('-');
      if(fmt==='HH:mm')return p.hour+':'+p.minute;
      throw Error('Unsupported date format '+fmt);
    }},
  });
  vm.runInContext(backend,context,{filename:'Code.gs'});
  const blob={getName:()=> 'December-Poster.jpg',getContentType:()=> 'image/jpeg',getBytes:()=>[1,2,3]};
  const payload={eventId:selected.id,editScope:'following',eventRevision:'instance-etag',
    imageRole:'header',imageFocus:'70,30',attachment:blob};
  return {context,master,selected,writes,locks,payload};
}

test('date-effective artwork preserves existing RRULE, EXDATE and attachments',()=>{
  const f=fixture();
  const priorRules=JSON.stringify(f.master.recurrence);
  const first=f.context.editorUploadFutureHeader(f.payload);
  assert.equal(first.uploaded,true);
  assert.equal(first.effectiveFrom,'2026-12-14');
  assert.equal(first.eventId,f.master.id);
  assert.equal(f.writes.length,1);
  assert.equal(JSON.stringify(f.master.recurrence),priorRules);
  assert.deepEqual(f.locks,['lock','release']);
  assert.equal(f.master.attachments.length,2);
  assert.equal(f.master.extendedProperties.shared.woHeaderImageId,'original-poster-id');
  assert.equal(f.master.extendedProperties.shared.woCategory,'community');
  const entries=headerImageTimeline(f.master.extendedProperties.shared.woHeaderTimeline);
  assert.equal(futureHeaderForDate(entries,'2026-12-07'),null);
  assert.equal(futureHeaderForDate(entries,'2026-12-13'),null);
  assert.equal(futureHeaderForDate(entries,'2026-12-14').id,'future-photo-0001');
  assert.equal(futureHeaderForDate(entries,'2027-01-04').focus,'70,30');
  assert.match(sync,/master\?\.attachments/);
  assert.match(sync,/futureHeaderForDate\(timeline,eventDate\)/);
  assert.match(sync,/!futureIds\.has\(a\.fileId\)/,
    'historical instances must not use future poster through legacy first-image fallback');
});

test('subsequent future-only art replaces effective header from new date without deleting earlier art',()=>{
  const f=fixture();
  f.context.editorUploadFutureHeader(f.payload);
  f.selected.start.dateTime='2027-02-01T10:00:00+00:00';
  const second=f.context.editorUploadFutureHeader({...f.payload,imageFocus:'50,50'});
  assert.equal(second.effectiveFrom,'2027-02-01');
  const timeline=headerImageTimeline(f.master.extendedProperties.shared.woHeaderTimeline);
  assert.equal(futureHeaderForDate(timeline,'2027-01-25').id,'future-photo-0001');
  assert.equal(futureHeaderForDate(timeline,'2027-02-01').id,'future-photo-0002');
  assert.equal(f.master.attachments.length,3);
  assert.equal(f.writes.length,2);
});

test('future-only upload rejects stale occurrences, non-header media and malformed history before writing',()=>{
  const f=fixture();
  assert.throws(()=>f.context.editorUploadFutureHeader({...f.payload,eventRevision:'old-etag'}),/Reload/);
  assert.throws(()=>f.context.editorUploadFutureHeader({...f.payload,imageRole:'gallery'}),/main picture/);
  f.master.extendedProperties.shared.woHeaderTimeline='{broken JSON';
  assert.throws(()=>f.context.editorUploadFutureHeader(f.payload),/saved picture dates/);
  assert.equal(f.writes.length,0);
});

test('timeline rejects corrupt date data and applies date cutoffs deterministically',()=>{
  assert.throws(()=>headerImageTimeline('{invalid'),/Malformed/);
  assert.throws(()=>headerImageTimeline(JSON.stringify([{from:'2026-12-14abc',id:'future-photo-0001'}])),/Invalid/);
  const timeline=headerImageTimeline(JSON.stringify([
    {from:'2027-02-01',id:'future-photo-0002'},
    {from:'2026-12-14',id:'future-photo-0001'},
  ]));
  assert.equal(futureHeaderForDate(timeline,'2026-12-13'),null);
  assert.equal(futureHeaderForDate(timeline,'2027-01-01').id,'future-photo-0001');
  assert.equal(futureHeaderForDate(timeline,'2027-02-01').id,'future-photo-0002');
});
