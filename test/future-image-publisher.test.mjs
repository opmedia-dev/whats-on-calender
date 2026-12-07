import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';

// Exercise the ACTUAL public publisher with fake Google Calendar/Drive API
// responses, not just a duplicate of its image selection logic.
test('website keeps earlier poster, applies new crop from December and continues in January', async t => {
  const root=path.resolve(import.meta.dirname,'..');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'whats-on-date-image-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  fs.mkdirSync(path.join(tmp,'scripts','lib'),{recursive:true});
  for(const file of fs.readdirSync(path.join(root,'scripts')).filter(x=>x.endsWith('.mjs')||x.endsWith('.py'))) {
    fs.copyFileSync(path.join(root,'scripts',file),path.join(tmp,'scripts',file));
  }
  for(const file of fs.readdirSync(path.join(root,'scripts','lib'))) {
    fs.copyFileSync(path.join(root,'scripts','lib',file),path.join(tmp,'scripts','lib',file));
  }
  fs.copyFileSync(path.join(root,'package.json'),path.join(tmp,'package.json'));
  fs.symlinkSync(path.join(root,'node_modules'),path.join(tmp,'node_modules'),'dir');
  fs.writeFileSync(path.join(tmp,'config.json'),JSON.stringify({
    calendarId:'test-calendar',timeZone:'Europe/London',
    pastDays:62,futureDays:400,maxAttachmentMB:8,
  }));
  const oldId='old-image-012345',newId='new-image-012345';
  const fileBytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAFElEQVR4nGOsDvzKAANMDEgANwcAWDwBydWBQ9kAAAAASUVORK5CYII=','base64');
  const oldAtt={fileId:oldId,fileUrl:'https://drive.google.com/file/d/'+oldId+'/view',
    title:'Original picture',mimeType:'image/png'};
  const master={id:'recurrence-12345',summary:'Weekly group',
    etag:'master-version',recurrence:['RRULE:FREQ=WEEKLY;BYDAY=MO'],
    start:{dateTime:'2026-09-07T10:00:00+01:00'},
    end:{dateTime:'2026-09-07T11:00:00+01:00'},
    attachments:[oldAtt],
    extendedProperties:{shared:{
      woHeaderImageId:oldId,woHeaderBeforeTimeline:oldId,woImageFocus:'20,60',
      woHeaderTimeline:JSON.stringify([{from:'2026-12-14',id:newId,focus:'70,30'}]),
    }},
  };
  const makeInstance=(day,extra={})=>({
    id:'instance-'+day,summary:'Weekly group',etag:'version-'+day,
    recurringEventId:master.id,status:'confirmed',visibility:'public',
    start:{dateTime:day+'T10:00:00Z'},end:{dateTime:day+'T11:00:00Z'},
    attachments:[oldAtt],
    ...extra,
  });
  const instances=[
    makeInstance('2026-12-07'),
    makeInstance('2026-12-14'),
    makeInstance('2027-01-04',{
      // Instance-specific metadata must not undo the later series picture.
      extendedProperties:{shared:{woHeaderImageId:oldId,woImageFocus:'10,90'}},
    }),
    makeInstance('2027-12-27'),
    makeInstance('2028-01-03'),
  ];
  const server=http.createServer((req,res)=>{
    const u=new URL(req.url,'http://localhost');
    if(u.pathname.endsWith('/events')) {
      const single=u.searchParams.get('singleEvents')==='true';
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({summary:'Test parish calendar',items:single?instances:[master]}));return;
    }
    if(u.pathname.includes('/files/')) {
      const fileId=decodeURIComponent(u.pathname.split('/files/')[1]);
      if(![oldId,newId].includes(fileId)){res.writeHead(404);res.end('File missing');return;}
      if(u.searchParams.get('alt')==='media') {
        res.setHeader('content-type','image/png');res.end(fileBytes);return;
      }
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({id:fileId,name:fileId+'.png',mimeType:'image/png',
        size:fileBytes.length,md5Checksum:'v1',modifiedTime:'2026-12-07T12:00:00Z'}));return;
    }
    res.writeHead(404);res.end('Unexpected path '+u.pathname);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const port=server.address().port;
  let output='';
  const child=spawn(process.execPath,[path.join(tmp,'scripts','sync-calendar.mjs')],{
    cwd:tmp,env:{...process.env,GOOGLE_API_KEY:'fixture',GCAL_ID:'test-calendar',
      GCAL_API_BASE:'http://127.0.0.1:'+port, GDRIVE_API_BASE:'http://127.0.0.1:'+port},
    stdio:['ignore','pipe','pipe'],
  });
  child.stdout.on('data',d=>{output+=d.toString()});
  child.stderr.on('data',d=>{output+=d.toString()});
  const exitCode=await new Promise((resolve,reject)=>{
    child.on('error',reject);child.on('close',resolve);
  });
  assert.equal(exitCode,0,output);
  const published=JSON.parse(fs.readFileSync(path.join(tmp,'data','events.json'),'utf8'));
  assert.equal(published.events.length,5,output);
  const images=new Map(published.events.map(e=>[
    e.start.slice(0,10),published.details[e.detail].image,
  ]));
  assert.match(images.get('2026-12-07').src,new RegExp(oldId.slice(0,12)));
  assert.equal(images.get('2026-12-07').position,'20% 60%');
  for(const day of ['2026-12-14','2027-01-04','2027-12-27','2028-01-03']){
    assert.match(images.get(day).src,new RegExp(newId.slice(0,12)),day);
    assert.equal(images.get(day).position,'70% 30%',day);
  }
  assert.notEqual(images.get('2026-12-07').src,images.get('2026-12-14').src,
    'a future image must not appear on earlier dates');
  assert.match(output,/5 event\(s\)/);
});
