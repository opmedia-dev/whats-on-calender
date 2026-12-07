import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { headerImageTimeline, futureHeaderForDate, futureHeaderPosition } from '../scripts/lib/future-image.mjs';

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
          if(changes.attachments)master.attachments=changes.attachments.map(a=>({
            ...a,fileId:a.fileId ||
              (a.fileUrl?.match(/\/d\/([A-Za-z0-9_-]+)\/view/)||[])[1] || '',
          }));
          master.extendedProperties.shared=changes.extendedProperties.shared;
          return {id,etag:'new-master-etag'};
        },
      },
    },
    Drive:{
      Files:{get:(id)=>({id,name:'Future event picture',mimeType:'image/jpeg',
        webViewLink:'https://drive.google.com/file/d/'+id+'/view'}),
       create:(meta,blob)=>{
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
  assert.equal(f.master.attachments.length,1,'future upload should not attach to the entire repeating series');
  assert.equal(f.writes[0].changes.attachments,undefined);
  assert.equal(f.master.extendedProperties.shared.woHeaderBeforeTimeline,'original-poster-id');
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
  assert.match(sync,/timeline\.filter\(x=>!x\.reuse/,
    'reused event photos must remain visible on earlier occurrences');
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
  assert.equal(f.master.attachments.length,1,'later uploads must remain Drive-only');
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

test('choosing an already attached image updates only future artwork, not the calendar dates',()=>{
 const f=fixture();
 const earlier=f.master.attachments[0].fileId;
 f.master.attachments.push({
  fileId:'existing-gallery-pic-123',fileUrl:'https://drive.google.com/file/d/existing-gallery-pic-123/view',
  title:'Gallery picture',mimeType:'image/jpeg',
 });
 const originalRecurrence=JSON.stringify(f.master.recurrence);
 const before=JSON.stringify(f.master.attachments);
 const result=f.context.editorSetFutureHeader({
  eventId:f.selected.id,editScope:'following',eventRevision:f.selected.etag,
  headerImageId:'existing-gallery-pic-123',imageFocus:'10,40',
 });
 assert.equal(result.saved,true);
 assert.equal(result.effectiveFrom,'2026-12-14');
 assert.equal(f.writes.length,1);
 assert.equal(JSON.stringify(f.master.recurrence),originalRecurrence);
 assert.equal(JSON.stringify(f.master.attachments),before);
 assert.equal(f.master.extendedProperties.shared.woHeaderImageId,earlier);
 assert.equal(f.writes[0].changes.attachments,undefined,
  'existing master attachment must not be duplicated');
 const timeline=headerImageTimeline(f.master.extendedProperties.shared.woHeaderTimeline);
 assert.equal(timeline[0].reuse,true);
 assert.equal(futureHeaderForDate(timeline,'2026-12-13'),null);
 assert.equal(futureHeaderForDate(timeline,'2026-12-14').id,'existing-gallery-pic-123');
 assert.equal(futureHeaderForDate(timeline,'2026-12-14').focus,'10,40');
});

test('a picture attached only to the selected occurrence is safely referenced by its master',()=>{
 const f=fixture();
 f.selected.attachments=[{
  fileId:'instance-pic-456789',fileUrl:'https://drive.google.com/file/d/instance-pic-456789/view',
  title:'Instance photo',mimeType:'image/png',
 }];
 const result=f.context.editorSetFutureHeader({
  eventId:f.selected.id,editScope:'following',eventRevision:f.selected.etag,
  headerImageId:'instance-pic-456789',imageFocus:'50,50',
 });
 assert.equal(result.saved,true);
 assert.equal(f.master.attachments.length,1,'instance-only attachment must not be attached to every past date');
 assert.equal(f.writes[0].changes.attachments,undefined);
 assert.equal(f.writes[0].options.supportsAttachments,false);
 assert.equal(f.master.recurrence.length,2);
});

test('choosing no main picture from a date leaves earlier events unchanged',()=>{
 const f=fixture();
 const res=f.context.editorSetFutureHeader({
  eventId:f.selected.id,editScope:'following',eventRevision:f.selected.etag,
  headerImageId:'none',imageFocus:'50,50',
 });
 assert.equal(res.saved,true);
 const history=headerImageTimeline(f.master.extendedProperties.shared.woHeaderTimeline);
 assert.equal(futureHeaderForDate(history,'2026-12-13'),null);
 assert.equal(futureHeaderForDate(history,'2026-12-14').id,'none');
 assert.equal(f.master.extendedProperties.shared.woHeaderImageId,'original-poster-id');
 assert.equal(f.master.attachments.length,1);
});

test('existing-image selection rejects unknown Drive files, stale revisions and unrelated scope',()=>{
 const f=fixture();
 const input={eventId:f.selected.id,editScope:'following',eventRevision:f.selected.etag,
  headerImageId:'random-other-event-1234',imageFocus:'50,50'};
 assert.throws(()=>f.context.editorSetFutureHeader(input),/not attached/);
 assert.throws(()=>f.context.editorSetFutureHeader({...input,headerImageId:'none',eventRevision:'stale'}),/Reload/);
 assert.throws(()=>f.context.editorSetFutureHeader({...input,editScope:'series'}),/From this date onwards/);
 assert.equal(f.writes.length,0);
});

test('newly uploaded future pictures stay hidden from older dates when selected again',()=>{
 const f=fixture();
 const first=f.context.editorUploadFutureHeader(f.payload);
 f.selected.start.dateTime='2027-02-01T10:00:00+00:00';
 const result=f.context.editorSetFutureHeader({
  eventId:f.selected.id,editScope:'following',eventRevision:f.selected.etag,
  headerImageId:first.fileId,imageFocus:'30,70',
 });
 assert.equal(result.saved,true);
 const timeline=headerImageTimeline(f.master.extendedProperties.shared.woHeaderTimeline);
 assert.equal(timeline[0].reuse,undefined);
 assert.equal(timeline[1].reuse,undefined);
 assert.equal(futureHeaderForDate(timeline,'2026-12-13'),null);
 assert.equal(futureHeaderForDate(timeline,'2027-02-01').id,first.fileId);
});


test('future-only crop uses valid CSS percentages across New Year and beyond',()=>{
 const f=fixture();
 f.context.editorUploadFutureHeader(f.payload);
 const history=headerImageTimeline(f.master.extendedProperties.shared.woHeaderTimeline);
 assert.equal(futureHeaderPosition(futureHeaderForDate(history,'2026-12-13')),'50% 50%');
 assert.equal(futureHeaderPosition(futureHeaderForDate(history,'2026-12-14')),'70% 30%');
 assert.equal(futureHeaderPosition(futureHeaderForDate(history,'2027-01-04')),'70% 30%');
 assert.equal(futureHeaderPosition(futureHeaderForDate(history,'2027-12-27')),'70% 30%');
 assert.equal(futureHeaderPosition(futureHeaderForDate(history,'2028-01-03')),'70% 30%');
 assert.match(sync,/futureHeaderPosition\(futureEntry\)/);
 assert.match(sync,/dateEffectiveMedia/,'website should fetch future-only media by trusted Drive ID');
 assert.match(sync,/woHeaderBeforeTimeline/,'website must keep historical picture unchanged');
});

test('reopening a future occurrence shows its scheduled image and crop',()=>{
 const f=fixture();
 const uploaded=f.context.editorUploadFutureHeader(f.payload);
 const viewed=f.context.editorGetEvent(f.selected.id,'following');
 assert.equal(viewed.headerImageId,uploaded.fileId);
 assert.equal(viewed.imageFocus,'70,30');
 assert.equal(viewed.futureImageFrom,'2026-12-14');
 assert.ok(viewed.attachments.some(a=>a.fileId===uploaded.fileId),
   'future-only image should be available in the edit preview');
 assert.equal(f.master.attachments.length,1);
});

test('a later crop-only change saves a new effective date and keeps the original recurring schedule',()=>{
 const f=fixture();
 const uploaded=f.context.editorUploadFutureHeader(f.payload);
 f.selected.start.dateTime='2027-02-01T10:00:00+00:00';
 const result=f.context.editorSetFutureHeader({
  eventId:f.selected.id,editScope:'following',eventRevision:f.selected.etag,
  headerImageId:uploaded.fileId,imageFocus:'12,85',
 });
 assert.equal(result.saved,true);
 const history=headerImageTimeline(f.master.extendedProperties.shared.woHeaderTimeline);
 assert.equal(futureHeaderPosition(futureHeaderForDate(history,'2027-01-25')),'70% 30%');
 assert.equal(futureHeaderPosition(futureHeaderForDate(history,'2027-02-01')),'12% 85%');
 assert.equal(f.master.attachments.length,1);
 assert.equal(f.master.recurrence.length,2);
});

test('cleanup removes old future-only master attachment references without deleting originals',()=>{
 const f=fixture();
 f.master.attachments.push({
  fileId:'previous-future-0001',
  fileUrl:'https://drive.google.com/file/d/previous-future-0001/view',
  title:'Previous future upload',mimeType:'image/png',
 });
 f.master.extendedProperties.shared.woHeaderTimeline=JSON.stringify([
  {from:'2026-11-16',id:'previous-future-0001',focus:'65,20'},
 ]);
 const result=f.context.editorUploadFutureHeader(f.payload);
 assert.equal(result.uploaded,true);
 assert.equal(f.master.attachments.length,1);
 assert.equal(f.master.attachments[0].fileId,'original-poster-id');
 assert.equal(f.writes[0].changes.attachments.length,1);
 assert.equal(f.writes[0].options.supportsAttachments,true);
 const history=headerImageTimeline(f.master.extendedProperties.shared.woHeaderTimeline);
 assert.equal(futureHeaderForDate(history,'2026-11-16').id,'previous-future-0001');
 assert.equal(futureHeaderForDate(history,'2026-12-14').id,result.fileId);
});


test('all editor scopes display the picture for the selected date, not just following',()=>{
 const f=fixture();
 const uploaded=f.context.editorUploadFutureHeader(f.payload);
 for(const scope of ['occurrence','series','following']){
  const viewed=f.context.editorGetEvent(f.selected.id,scope);
  assert.equal(viewed.effectiveHeaderImageId,uploaded.fileId,scope);
  assert.equal(viewed.effectiveImageFocus,'70,30',scope);
  assert.equal(viewed.futureImageFrom,'2026-12-14',scope);
  assert.equal(viewed.hasPictureTimeline,true,scope);
  assert.equal(viewed.scheduledPictureBoundary,true,scope);
  assert.ok(viewed.scheduledImageIds.includes(uploaded.fileId),scope);
  assert.ok(viewed.attachments.some(a=>a.fileId===uploaded.fileId),scope);
  if(scope==='following'){
   assert.equal(viewed.headerImageId,uploaded.fileId);
   assert.equal(viewed.imageFocus,'70,30');
  }else{
   assert.equal(viewed.headerImageId,'original-poster-id',
     'other editing scopes must not accidentally save future image as global image');
  }
 }
 assert.equal(f.master.attachments.length,1);
});

test('earlier dates do not preview scheduled future pictures or legacy inherited future attachments',()=>{
 const f=fixture();
 const uploaded=f.context.editorUploadFutureHeader(f.payload);
 const future={fileId:uploaded.fileId,
  fileUrl:'https://drive.google.com/file/d/'+uploaded.fileId+'/view',
  title:'Future-only photo',mimeType:'image/jpeg'};
 // Simulate old releases which attached a future picture to the whole series.
 f.master.attachments.push(future);
 f.selected.attachments=[future];
 f.selected.start.dateTime='2026-12-07T10:00:00+00:00';
 for(const scope of ['occurrence','series','following']){
  const viewed=f.context.editorGetEvent(f.selected.id,scope);
  assert.equal(viewed.effectiveHeaderImageId,'original-poster-id',scope);
  assert.equal(viewed.scheduledPictureActive,false,scope);
  assert.equal(viewed.futureImageFrom,'',scope);
  assert.ok(!viewed.attachments.some(a=>a.fileId===uploaded.fileId),
    'future image must not appear as header or gallery on an earlier date');
  assert.equal(viewed.effectiveImageFocus,'50,50');
 }
 assert.equal(f.master.recurrence.length,2);
});

test('undo a boundary picture change reveals the previous picture without touching Google Drive',()=>{
 const f=fixture();
 const uploaded=f.context.editorUploadFutureHeader(f.payload);
 const priorRules=JSON.stringify(f.master.recurrence);
 const result=f.context.editorUndoFutureHeaderChange({
  eventId:f.selected.id,editScope:'following',eventRevision:f.selected.etag,
 });
 assert.equal(result.saved,true);
 assert.equal(result.undone,true);
 assert.equal(JSON.stringify(f.master.recurrence),priorRules);
 const history=headerImageTimeline(f.master.extendedProperties.shared.woHeaderTimeline);
 assert.equal(history.length,0);
 assert.equal(f.master.extendedProperties.shared.woHeaderBeforeTimeline,'original-poster-id');
 assert.equal(f.master.extendedProperties.shared.woHeaderImageId,'original-poster-id');
 assert.equal(f.master.attachments.length,1);
 const view=f.context.editorGetEvent(f.selected.id,'following');
 assert.equal(view.effectiveHeaderImageId,'original-poster-id');
 assert.equal(view.scheduledPictureBoundary,false);
 assert.throws(()=>f.context.editorUndoFutureHeaderChange({
  eventId:f.selected.id,editScope:'following',eventRevision:f.selected.etag,
 }),/no picture change to undo/);
});

test('stopping a scheduled picture from a selected date saves a no-picture boundary, not a deletion',()=>{
 const f=fixture();
 const uploaded=f.context.editorUploadFutureHeader(f.payload);
 f.selected.start.dateTime='2027-01-04T10:00:00+00:00';
 const change=f.context.editorSetFutureHeader({
  eventId:f.selected.id,editScope:'following',eventRevision:f.selected.etag,
  headerImageId:'none',imageFocus:'50,50',
 });
 assert.equal(change.saved,true);
 const history=headerImageTimeline(f.master.extendedProperties.shared.woHeaderTimeline);
 assert.equal(futureHeaderForDate(history,'2026-12-14').id,uploaded.fileId);
 assert.equal(futureHeaderForDate(history,'2027-01-04').id,'none');
 assert.equal(f.context.editorGetEvent(f.selected.id,'occurrence').effectiveHeaderImageId,'none');
 assert.equal(f.master.recurrence.length,2);
});


test('an individually edited occurrence keeps its original picture before the future cutoff',()=>{
 const f=fixture();
 f.context.editorUploadFutureHeader(f.payload);
 f.selected.start.dateTime='2026-12-07T10:00:00+00:00';
 f.selected.extendedProperties={shared:{woHeaderImageId:'one-off-poster-123'}};
 f.selected.attachments=[{
  fileId:'one-off-poster-123',
  fileUrl:'https://drive.google.com/file/d/one-off-poster-123/view',
  title:'One-off poster',mimeType:'image/jpeg',
 }];
 for(const scope of ['occurrence','series','following']){
  const viewed=f.context.editorGetEvent(f.selected.id,scope);
  assert.equal(viewed.effectiveHeaderImageId,'one-off-poster-123',scope);
  assert.ok(viewed.attachments.some(x=>x.fileId==='one-off-poster-123'),scope);
  assert.equal(viewed.futureImageFrom,'',scope);
 }
});
