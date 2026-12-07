import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 940 } });
  const errors = [];
  page.on('dialog', dialog => dialog.accept()); // Accept discard-confirmation during the close-flow smoke test.
  page.on('pageerror', error => errors.push(error.stack || error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const url = pathToFileURL(path.resolve('site/admin-demo.html')).href;
  await page.goto(url);
  // A monthly poster must have its OWN compact publishing workflow, not the
  // event creation dialog with recurrence, location and visibility settings.
  await page.locator('#newMonthly').click();
  assert.equal(await page.locator('#monthlyDialog').isVisible(),true);
  assert.equal(await page.locator('#editorDialog').isVisible(),false);
  assert.equal(await page.locator('#monthlyForm input').count(),3,
    'monthly manager needs only month, file and revision');
  const selectedMonth=await page.locator('#monthlyMonth').inputValue();
  await page.locator('#monthlyNextMonth').click();
  assert.notEqual(await page.locator('#monthlyMonth').inputValue(),selectedMonth,
    'staff can select next month in one click');
  assert.equal(await page.locator('#monthlyNextMonth').getAttribute('aria-pressed'),'true');
  await page.locator('#monthlyThisMonth').click();
  assert.equal(await page.locator('#monthlyMonth').inputValue(),selectedMonth);
  assert.equal(await page.locator('#monthlyThisMonth').getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('#monthlySave').isDisabled(),true,
    'read-only demonstration cannot publish changes');
  const samplePoster = await sharp(Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1100">'+
    '<rect width="800" height="1100" fill="#f7eae6"/>'+
    '<rect width="800" height="260" fill="#7a1424"/>'+
    '<text x="52" y="140" font-size="68" fill="#fff" font-family="Arial">WHAT’S ON</text>'+
    '<text x="52" y="220" font-size="47" fill="#f3df8f" font-family="Arial">NOVEMBER</text>'+
    '<text x="52" y="430" font-size="36" fill="#7a1424" font-family="Arial">Weekly parish services</text>'+
    '<text x="52" y="560" font-size="36" fill="#7a1424" font-family="Arial">Community coffee mornings</text>'+
    '<text x="52" y="690" font-size="36" fill="#7a1424" font-family="Arial">Music and concerts</text>'+
    '</svg>')).png().toBuffer();
  await page.locator('#monthlyFile').setInputFiles({
    name:'november-poster.png',mimeType:'image/png',buffer:samplePoster,
  });
  assert.equal(await page.locator('#monthlyPreviewImage').isVisible(),true);
  assert.match(await page.locator('#monthlyFileName').textContent(),/november-poster\.png/);
  assert.match(await page.locator('#monthlyPreviewMonth').textContent(),/20\d\d/);
  // Regression: the upload used to disable month/file BEFORE passing the
  // form to google.script.run. Disabled controls vanish from Apps Script's
  // form serialization even though the image preview still looked correct.
  const submitting=await page.evaluate(()=>{
    // The public demo runs its application in an isolated module, so model
    // the actual locked form DOM that monthlyRender creates (inert, not disabled).
    const form=document.getElementById('monthlyForm');
    form.inert=true;
    form.setAttribute('aria-busy','true');
    const data=new FormData(form);
    const file=data.get('attachment');
    const actual={
      inert:form.inert,
      busy:form.getAttribute('aria-busy'),
      month:data.get('month'),
      fileName:file?.name,
      fileType:file?.type,
      fileSize:file?.size,
      fileInputDisabled:document.getElementById('monthlyFile').disabled,
      monthInputDisabled:document.getElementById('monthlyMonth').disabled,
    };
    form.inert=false;
    form.setAttribute('aria-busy','false');
    return actual;
  });
  assert.equal(submitting.inert,true,'form is locked against user edits while uploading');
  assert.equal(submitting.busy,'true');
  assert.match(submitting.month,/^\d{4}-\d{2}$/,'the selected month must survive serialization');
  assert.equal(submitting.fileName,'november-poster.png','selected file must survive serialization');
  assert.equal(submitting.fileType,'image/png');
  assert.equal(submitting.fileSize,samplePoster.byteLength,'upload must preserve full file content');
  assert.equal(submitting.fileInputDisabled,false);
  assert.equal(submitting.monthInputDisabled,false);
  await page.screenshot({path:'ui-review/monthly-poster-desktop.png'});
  await page.setViewportSize({width:420,height:860});
  await page.screenshot({path:'ui-review/monthly-poster-mobile.png'});
  // All common raster formats should work in the monthly manager, not only PNG.
  const jpegPoster=await sharp(samplePoster).jpeg().toBuffer();
  await page.locator('#monthlyFile').setInputFiles({
    name:'december-poster.jpg',mimeType:'image/jpeg',buffer:jpegPoster,
  });
  assert.equal(await page.locator('#monthlyPreviewImage').isVisible(),true);
  assert.match(await page.locator('#monthlyFileName').textContent(),/december-poster\.jpg/);
  const webpPoster=await sharp(samplePoster).webp().toBuffer();
  await page.locator('#monthlyFile').setInputFiles({
    name:'december-poster.webp',mimeType:'image/webp',buffer:webpPoster,
  });
  assert.equal(await page.locator('#monthlyPreviewImage').isVisible(),true);
  await page.locator('#monthlyFile').setInputFiles({
    name:'unsafe.svg',mimeType:'image/svg+xml',buffer:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
  });
  assert.equal(await page.locator('#monthlyFile').evaluate(el=>el.files.length),0,
    'active SVG content cannot be submitted as a public poster');
  assert.match(await page.locator('#monthlyStatus').textContent(),/SVG files cannot be uploaded/);
  await page.locator('#monthlyFile').setInputFiles([]);
  await page.locator('#monthlyCancel').click();
  assert.equal(await page.locator('#monthlyDialog').isVisible(),false);
  await page.setViewportSize({width:1400,height:940});
  await page.waitForFunction(() => /^[0-9]+m [0-9]{2}s$/.test(document.getElementById('refresh-countdown')?.textContent || ''));
  assert.match(await page.locator('#refresh-time').textContent(), /^[0-9]{2}:[0-9]{2}$/);
  assert.ok((await page.locator('#refresh-history').getAttribute('href')).includes('/actions/workflows/deploy.yml'));
  await page.getByText('Demonstration · read-only').waitFor({ timeout: 15000 });
  assert.equal(await page.locator('header.app-topbar #refresh-countdown').count(),1,'countdown belongs in header');
  assert.equal(await page.locator('.editor-refresh-status').count(),0,'standalone refresh panel is removed');
  console.log('Loaded demo:', url);
  fs.mkdirSync('ui-review', {recursive:true});
  assert.equal(await page.locator('.workspace-grid').count(),1,'Events workspace must render');
  assert.ok(await page.locator('#agendaList .agenda-item').count() >= 1,'Agenda must include the current demo events');
  await page.screenshot({path:'ui-review/event-manager-calendar-desktop.png',fullPage:true});
  await page.locator('#eventSearch').fill('Sunday Eucharist');
  assert.equal(await page.locator('#agendaList .agenda-item').count(),1,'Search should filter agenda');
  assert.equal(await page.locator('.cal-day .event-pill').count(),1,'Search should filter calendar');
  await page.locator('#categoryFilter').selectOption('music');
  assert.equal(await page.locator('#agendaList .agenda-item').count(),0,'Category and search compose');
  assert.match(await page.locator('#agendaList').textContent(),/No matching events/);
  await page.locator('#clearFilters').click();
  assert.equal(await page.locator('#eventSearch').inputValue(),'');
  assert.equal(await page.locator('#categoryFilter').inputValue(),'');
  assert.ok(await page.locator('#agendaList .agenda-item').count() >= 1,'Clear restores agenda');
  const controlHeights=await page.locator('#eventSearch, #categoryFilter, #clearFilters').evaluateAll(els=>els.map(el=>Math.round(el.getBoundingClientRect().height)));
  assert.ok(Math.max(...controlHeights)-Math.min(...controlHeights)<=2,
    'calendar filter controls should share one height: '+controlHeights.join(','));
  assert.equal(await page.locator('#demoRecurringHint').isVisible(),true,'demo explains recurring examples');

  async function assertModal(label) {
    const modal = page.locator('#editorDialog');
    const opened = await modal.evaluate(el => el.open);
    if (!opened) {
      console.error('Modal failed for:', label);
      console.error('Status:', await page.locator('#status').textContent());
      console.error('Browser errors:', errors);
      await page.screenshot({ path: '/tmp/event-editor-failure.png', fullPage: true });
    }
    assert.equal(opened, true, label + ' must open the editor dialog');
    assert.equal(await modal.locator('#pvTitle').count(), 1, 'live preview should be inside modal');
    assert.equal(await page.locator('#save').isDisabled(), true, 'demo may not save events');
  }

  // Standalone demo: real recurrence scope controls, with no Google write.
  await page.locator('#agendaList .agenda-item').filter({hasText:'Choir Practice'}).click();
  await assertModal('weekly recurring example');
  assert.equal(await page.locator('#scopeBox').isVisible(),true);
  assert.equal(await page.locator('#scopeBox .scope-option').count(),3);
  assert.equal(await page.locator('#repeat').inputValue(),'weekly');
  assert.equal(await page.locator('#repeat').isDisabled(),true);
  await page.locator('input[name=scope][value=following]').check();
  await page.waitForFunction(()=>document.querySelector('input[name=scope][value=following]').checked &&
    !document.getElementById('repeat').disabled);
  await page.locator('#repeat').selectOption('custom');
  assert.equal(await page.locator('#customRepeat').isVisible(),true);
  await page.screenshot({path:'ui-review/event-manager-recurring-desktop.png'});
  await page.locator('#closeEditor').click();
  await page.locator('#appConfirmYes').click();
  await page.locator('#agendaList .agenda-item').filter({hasText:'Community Craft Circle'}).click();
  await assertModal('fortnightly recurring example');
  await page.locator('input[name=scope][value=series]').check();
  await page.waitForFunction(()=>document.querySelector('input[name=scope][value=series]').checked &&
    !document.getElementById('repeat').disabled);
  assert.equal(await page.locator('#repeat').inputValue(),'custom');
  assert.equal(await page.locator('#customRepeat').isVisible(),true);
  assert.equal(await page.locator('#repeatInterval').inputValue(),'2');
  assert.equal(await page.locator('#repeatEnds').inputValue(),'count');
  assert.equal(await page.locator('#repeatCount').inputValue(),'12');
  assert.equal(await page.locator('#startDate').isDisabled(),true);
  assert.equal(await page.locator('#seriesDateHint').isVisible(),true);
  await page.locator('#closeEditor').click();

  await page.locator('#newEvent').click();
  await assertModal('New event');
  assert.equal(await page.locator('#dialogTitle').textContent(), 'New event');
  assert.equal(await page.locator('.form-group-heading').count(),4,'Editor fields must be grouped');
  assert.ok(await page.locator('.editor-footer #save').count()===1,'Save must be accessible in footer');
  await page.screenshot({path:'ui-review/event-manager-editor-desktop.png'});
  // Reproduce the reported bug: choose an image for an unsaved new event,
  // discard it, then open another event. No image or file may cross over.
  const tinyPng = await sharp({create:{width:90,height:240,channels:3,background:'#a66d52'}}).png().toBuffer();
  await page.locator('#uploadAttachment').setInputFiles({
    name: 'draft-header.png', mimeType: 'image/png', buffer: tinyPng,
  });
  assert.equal(await page.locator('#uploadAttachment').evaluate(el => el.files.length), 1);
  const imgState = await page.locator('#previewHeaderImage').evaluate(el => ({
    hidden:el.hidden,src:el.getAttribute('src'),width:el.getBoundingClientRect().width,
    height:el.getBoundingClientRect().height,display:getComputedStyle(el).display,
    parent:el.parentElement.className,role:document.querySelector('#imageRole').value,
    upload:document.querySelector('#uploadAttachment').files[0]?.type,
  }));
  console.log('Draft header image preview:', JSON.stringify(imgState));
  assert.equal(await page.locator('#previewHeaderImage').isVisible(), true,
    'unsaved image should preview in the current draft');
  assert.equal(await page.locator('#imageFocusControls').isVisible(),true);
  assert.equal(await page.locator('#uploadSelected').isVisible(),true,'selected file has clear summary');
  assert.equal(await page.locator('#uploadSelectedName').textContent(),'draft-header.png');
  assert.equal(await page.locator('.crop-pad button').count(),9);
  await page.locator('.crop-pad button[data-focus="50,100"]').click();
  assert.equal(await page.locator('#previewHeaderImage').evaluate(el=>el.style.objectPosition),'50% 100%');
  await page.locator('.crop-pad button[data-focus="0,0"]').click();
  assert.equal(await page.locator('#previewHeaderImage').evaluate(el=>el.style.objectPosition),'0% 0%');
  await page.locator('#resetImageFocus').click();
  assert.equal(await page.locator('#previewHeaderImage').evaluate(el=>el.style.objectPosition),'50% 50%');
  const rect = await page.locator('#previewHeaderImage').boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2 + 30, {steps:5});
  await page.mouse.up();
  assert.notEqual(await page.locator('#previewHeaderImage').evaluate(el=>el.style.objectPosition),'50% 50%',
    'dragging a portrait image changes its crop position');
  await page.locator('#imageRole').selectOption('gallery');
  assert.equal(await page.locator('#previewGallery').isVisible(), true,
    'gallery selection should not replace the header');
  await page.locator('#closeEditor').click();
  assert.equal(await page.locator('#appConfirmDialog').isVisible(),true,'discard confirmation is rendered on-site');
  await page.locator('#appConfirmCancel').click();
  assert.equal(await page.locator('#editorDialog').evaluate(el => el.open),true,'cancelling keeps the editor open');
  await page.locator('#closeEditor').click();
  await page.locator('#appConfirmYes').click();
  assert.equal(await page.locator('#editorDialog').evaluate(el => el.open), false);
  await page.locator('.event-pill').first().click();
  await assertModal('existing event after discarded draft image');
  assert.equal(await page.locator('#uploadAttachment').evaluate(el => el.files.length), 0,
    'discarded file input must never persist in a different event');
  assert.equal(await page.locator('#previewHeaderImage').isVisible(), false,
    'discarded header preview must never persist in another event');
  assert.equal(await page.locator('#previewGallery').isVisible(), false,
    'discarded gallery preview must never persist in another event');
  await page.locator('#closeEditor').click();
  await page.locator('#newEvent').click();
  await assertModal('New event');
  await page.locator('#title').fill('Test Parish Event');
  assert.equal(await page.locator('#pvTitle').textContent(), 'Test Parish Event');
  await page.locator('#description').fill('Read details');
  await page.locator('[data-format="createLink"]').click();
  assert.equal(await page.locator('#appConfirmDialog').isVisible(),true,'link entry uses an in-app dialog');
  await page.locator('#appConfirmInput').fill('javascript:alert(1)');
  await page.locator('#appConfirmYes').click();
  assert.match(await page.locator('#appConfirmInputError').textContent(),/valid https:/);
  assert.equal(await page.locator('#appConfirmDialog').isVisible(),true,'invalid URL remains in the in-app prompt');
  await page.locator('#appConfirmCancel').click();
  assert.equal(await page.locator('#appConfirmDialog').isVisible(),false);
  await page.locator('#closeEditor').click();
  await page.locator('#appConfirmYes').click();
  assert.equal(await page.locator('#editorDialog').evaluate(el => el.open), false, 'close should dismiss modal');

  await page.locator('.date-btn').first().click();
  await assertModal('click calendar date');
  await page.locator('#closeEditor').click();

  await page.locator('.event-pill').first().click();
  await assertModal('click existing event');
  assert.equal(await page.locator('#dialogTitle').textContent(), 'Edit event');
  // The first demo event can be recurring. For a single occurrence the
  // recurrence selector is intentionally disabled; switch to series scope
  // before testing its custom-repeat form.
  if (await page.locator('#repeat').isDisabled()) {
    assert.equal(await page.locator('#scopeBox').isVisible(), true);
    await page.locator('input[name="scope"][value="series"]').check();
    await page.locator('#repeat').waitFor({state:'visible'});
    assert.equal(await page.locator('#repeat').isEnabled(), true);
  }
  await page.locator('#repeat').selectOption('custom');
  assert.equal(await page.locator('#customRepeat').isVisible(), true, 'custom repeat should reveal controls');
  await page.locator('#repeatInterval').fill('2');
  await page.locator('#repeatEnds').selectOption('count');
  assert.equal(await page.locator('#repeatCountField').isVisible(), true, 'count end should show input');
  await page.locator('#closeEditor').click();
  await page.locator('#appConfirmYes').click();

  await page.locator('#newEvent').click();
  await assertModal('reopening New event after editing');
  await page.locator('#resetChanges').click();
  await assertModal('Reset changes');
  assert.equal(await page.locator('#title').inputValue(), '');
  await page.locator('#closeEditor').click();

  // Drive the real scope-change handlers with a simulated Apps Script backend.
  // The read-only demo intentionally closes its functions in an IIFE.
  const linkedPage = await browser.newPage({viewport:{width:1400,height:940}});
  linkedPage.on('pageerror', error => errors.push(error.stack || error.message));
  linkedPage.on('dialog', dialog => dialog.accept());
  await linkedPage.addInitScript(() => {
    const now = new Date();
    const date = new Intl.DateTimeFormat('en-CA', {
      timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit',
    }).format(now);
    const eventId='private-recurring-instance';
    const mockedEvent={
      id:eventId,selectedId:eventId,seriesId:'private-recurring-master',
      title:'Private weekly meeting',category:'general',categorySource:'selected',
      startDate:date,endDate:date,startTime:'10:00',endTime:'11:00',
      allDay:false,description:'Private meeting',location:'Hall',repeat:'weekly',
      featured:false,visibility:'private',revision:'etag',isRecurring:true,
      isInstance:true,headerImageId:'test-attachment-2026',attachments:[{
        fileId:'test-attachment-2026',mimeType:'image/png',
        title:'907e3e0a-c45c-f6f1-69a5-c28361091cfe.png',
        fileUrl:'https://drive.google.com/file/d/test-attachment-2026/view',
      }],
    };
    const scopeEvents=[{
      id:eventId,seriesId:'private-recurring-master',isInstance:true,recurring:true,
      title:'Private weekly meeting',category:'general',
      start:date+'T10:00:00Z',end:date+'T11:00:00Z',visibility:'private',
      allDay:false,
    }];
    function runner(success, failure) {
      return {
        withSuccessHandler: fn => runner(fn,failure),
        withFailureHandler: fn => runner(success,fn),
        editorBootstrap: () => success({
          calendarName:'Parish',timeZone:'Europe/London',
          capabilities:{eventCrud:true,recurring:true,imageUpload:false},
        }),
        editorListEvents: () => success(scopeEvents),
        editorGetEvent: (id,scope) => success({
          ...mockedEvent,selectedId:id,editScope:scope,
          isInstance:scope!=='series',
          ...(scope==='series' ? {
            id:'private-recurring-master',selectedOccurrenceDate:date,
            seriesStartDate:'2026-01-05',
          } : {}),
        }),
        editorRemoveAttachment: (id,scope,revision,fileId) => {
          mockedEvent.attachments=mockedEvent.attachments.filter(a => a.fileId!==fileId);
          mockedEvent.headerImageId='none';
          success({removed:true,driveFileRetained:true,eventId:id,revision:'next-etag'});
        },
      };
    }
    window.google={script:{run:runner(()=>{},()=>{})}};
  });
  await linkedPage.route('https://drive.google.com/thumbnail**', route => route.fulfill({
    status:200,contentType:'image/png',body:tinyPng,
  }));
  await linkedPage.goto(url);
  await linkedPage.getByText('Google Calendar · editor').waitFor({timeout:15000});
  await linkedPage.locator('.event-pill').first().click();
  await linkedPage.locator('#scopeBox .scope-option').first().waitFor();
  assert.equal(await linkedPage.locator('#scopeBox .scope-option').count(),3);
  assert.equal(await linkedPage.locator('#visibility').inputValue(),'private');
  // Real Drive attachment UI: thumbnails, compact selection and working
  // pointer drag on a previously uploaded header (not just draft photos).
  await linkedPage.locator('#attachmentList .attachment-item').first().waitFor();
  assert.equal(await linkedPage.locator('#attachmentList .attachment-item').count(),1);
  assert.equal(await linkedPage.locator('.attachment-meta strong').textContent(),'Image 1');
  assert.equal(await linkedPage.locator('.attachment-thumb').count(),1);
  assert.equal(await linkedPage.locator('.attachment-choice input').isChecked(),true);
  assert.equal(await linkedPage.locator('#attachmentList button.attachment-remove').count(),1);
  assert.equal(await linkedPage.locator('.attachment-no-header').isVisible(),true);
  await linkedPage.locator('#previewHeaderImage').evaluate(img => img.decode());
  await linkedPage.locator('#art').scrollIntoViewIfNeeded();
  assert.equal(await linkedPage.locator('#previewHeaderImage').getAttribute('draggable'),'false');
  const existingBefore = await linkedPage.locator('#previewHeaderImage').evaluate(img=>img.style.objectPosition);
  const frameRect = await linkedPage.locator('#art').boundingBox();
  await linkedPage.mouse.move(frameRect.x+frameRect.width/2,frameRect.y+frameRect.height/2);
  await linkedPage.mouse.down();
  await linkedPage.mouse.move(frameRect.x+frameRect.width/2,frameRect.y+frameRect.height/2-80,{steps:8});
  await linkedPage.mouse.up();
  const existingAfter = await linkedPage.locator('#previewHeaderImage').evaluate(img=>img.style.objectPosition);
  assert.notEqual(existingAfter,existingBefore,'dragging an existing Drive thumbnail adjusts crop');
  await linkedPage.locator('#resetImageFocus').click();
  await linkedPage.locator('.attachment-no-header input').check();
  assert.equal(await linkedPage.locator('#previewHeaderImage').isVisible(),false);
  await linkedPage.locator('.attachment-choice input').check();
  assert.equal(await linkedPage.locator('#previewHeaderImage').isVisible(),true);

  assert.equal(await linkedPage.locator('#visibility').isDisabled(),true);
  assert.match(await linkedPage.locator('#visibilityHint').textContent(), /Visibility: Private/);
  const scopeGeometry = await linkedPage.locator('#scopeBox').evaluate(fieldset => ({
    height:fieldset.getBoundingClientRect().height,
    labels:[...fieldset.querySelectorAll('.scope-option')].map(label=>{
      const radio=label.querySelector('input').getBoundingClientRect();
      const span=label.querySelector('span').getBoundingClientRect();
      return {radioX:radio.x,radioMidY:radio.y+radio.height/2,
        radioWidth:radio.width,textX:span.x,textMidY:span.y+span.height/2,
        labelHeight:label.getBoundingClientRect().height};
    }),
  }));
  assert.ok(scopeGeometry.height < 240, 'scope choices must be compact: '+JSON.stringify(scopeGeometry));
  for (const choice of scopeGeometry.labels) {
    assert.ok(choice.radioWidth <= 20, 'radio input must not expand across the row');
    assert.ok(choice.radioX + choice.radioWidth <= choice.textX,
      'radio must appear immediately before its label');
    assert.ok(Math.abs(choice.radioMidY-choice.textMidY) < 6,
      'radio and label text must share a horizontal baseline');
    assert.ok(choice.labelHeight < 58, 'one choice must not fill multiple rows');
  }
  await linkedPage.locator('input[name=scope][value=following]').check();
  await linkedPage.locator('#appConfirmDialog').waitFor();
  await linkedPage.locator('#appConfirmYes').click();
  await linkedPage.waitForFunction(() => {
    const select=document.getElementById('visibility');
    return select && !select.disabled && document.querySelector('input[name=scope][value=following]').checked;
  });
  assert.equal(await linkedPage.locator('#visibility').inputValue(),'private');
  await linkedPage.locator('#visibility').selectOption('public');
  assert.equal(await linkedPage.locator('#visibility').inputValue(),'public');
  await linkedPage.locator('input[name=scope][value=series]').check();
  await linkedPage.locator('#appConfirmDialog').waitFor();
  await linkedPage.locator('#appConfirmYes').click();
  await linkedPage.waitForFunction(() => {
    return document.querySelector('input[name=scope][value=series]').checked &&
      !document.getElementById('visibility').disabled &&
      document.getElementById('visibility').value==='private';
  });
  assert.match(await linkedPage.locator('#visibilityHint').textContent(), /all dates/);
  assert.equal(await linkedPage.locator('#startDate').inputValue(),
    await linkedPage.evaluate(() => new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())),
    'the date clicked must stay visible when switching to All in series');
  assert.equal(await linkedPage.locator('#startDate').isDisabled(),true,
    'selected reference date is not editable in all-series scope');
  assert.match(await linkedPage.locator('#seriesDateHint').textContent(),/2026-01-05/);
  assert.equal(await linkedPage.locator('.attachment-remove').count(),1);
  await linkedPage.locator('.attachment-remove').first().click();
  assert.equal(await linkedPage.locator('#appConfirmDialog').isVisible(),true);
  assert.match(await linkedPage.locator('#appConfirmMessage').textContent(),/file will stay in Google Drive/);
  await linkedPage.locator('#appConfirmCancel').click();
  assert.equal(await linkedPage.locator('#attachmentList .attachment-item').count(),1,'cancel keeps attachment');
  await linkedPage.locator('.attachment-remove').first().click();
  await linkedPage.locator('#appConfirmYes').click();
  await linkedPage.waitForFunction(() => document.querySelectorAll('#attachmentList .attachment-item').length === 0);
  assert.match(await linkedPage.locator('#appNoticeText').textContent(),/original file retained in Google Drive/i);
  await linkedPage.locator('#title').fill('');
  await linkedPage.locator('#save').click();
  assert.equal(await linkedPage.locator('#appNotice').isVisible(),true,'required-field errors appear within editor');
  assert.match(await linkedPage.locator('#appNoticeText').textContent(),/Enter an event title/);
  assert.equal(await linkedPage.locator('#title').getAttribute('aria-invalid'),'true');
  await linkedPage.locator('#title').fill('Private weekly meeting');
  await linkedPage.locator('#appNoticeClose').click();
  await linkedPage.locator('#uploadAttachment').setInputFiles({
    name:'testing.png',mimeType:'image/png',buffer:tinyPng,
  });
  await linkedPage.locator('#save').click();
  assert.equal(await linkedPage.locator('#appNotice').isVisible(),true,'an upload error is shown in-app');
  assert.equal(await linkedPage.locator('#appNotice').getAttribute('data-kind'),'error');
  assert.match(await linkedPage.locator('#appNoticeText').textContent(),/image upload folder has not been set up/);
  await linkedPage.locator('#appNoticeClose').click();
  assert.equal(await linkedPage.locator('#appNotice').isVisible(),false,'error notification can be dismissed');
  await linkedPage.close();

  // Regression: a recurring event with an image used to ask two back-to-back
  // confirmations and could silently return without saving either part.
  // Drive the real form with an Apps Script test double (never live Calendar).
  const savePage=await browser.newPage({viewport:{width:1400,height:940}});
  savePage.on('pageerror', error=>errors.push(error.stack||error.message));
  await savePage.addInitScript(()=>{
    const date=new Intl.DateTimeFormat('en-CA',{
      timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit',
    }).format(new Date());
    const instanceId='weekly-save-instance';
    const fixture={
      id:instanceId,selectedId:instanceId,seriesId:'weekly-master',
      title:'Weekly parish group',category:'general',categorySource:'selected',
      startDate:date,endDate:date,startTime:'10:00',endTime:'11:00',
      allDay:false,description:'Weekly group',location:'Parish hall',repeat:'weekly',
      featured:false,visibility:'default',revision:'etag',isRecurring:true,
      isInstance:true,
      attachments:[
       {fileId:'original-header-00001',fileUrl:'https://drive.google.com/file/d/original-header-00001/view',
        title:'Original photo',mimeType:'image/jpeg'},
       {fileId:'existing-gallery-002',fileUrl:'https://drive.google.com/file/d/existing-gallery-002/view',
        title:'Gallery photo',mimeType:'image/png'},
      ],
      headerImageId:'original-header-00001',imageFocus:'50,50',
    };
    const events=[{id:instanceId,seriesId:'weekly-master',recurring:true,
      title:'Weekly parish group',category:'general',start:date+'T10:00:00Z',
      end:date+'T11:00:00Z'}];
    window.__saveUploadCalls=[];
    function runner(success,failure){
      return {
        withSuccessHandler: fn=>runner(fn,failure),
        withFailureHandler: fn=>runner(success,fn),
        editorBootstrap: ()=>success({calendarName:'Parish',timeZone:'Europe/London',
          capabilities:{eventCrud:true,recurring:true,imageUpload:true}}),
        editorListEvents: ()=>success(events),
        editorGetEvent: (id,scope)=>{
          const dated=window.__datedPictureMode===true;
          const isPast=window.__datedPicturePast===true;
          const active=dated&&!isPast;
          const scheduledId='scheduled-header-001';
          const scheduledMedia={fileId:scheduledId,
            fileUrl:'https://drive.google.com/file/d/'+scheduledId+'/view',
            title:'Scheduled poster',mimeType:'image/png',scheduledOnly:true};
          success({...fixture,
            id:scope==='series'?'weekly-master':instanceId,
            editScope:scope,selectedId:instanceId,isInstance:scope!=='series',
            ...(scope==='series'?{selectedOccurrenceDate:date,seriesStartDate:date}:{}),
            ...(dated?{
              hasPictureTimeline:true,effectiveHeaderImageId:active?scheduledId:'original-header-00001',
              effectiveImageFocus:active?'73,18':'50,50',
              futureImageFrom:active?date:'',
              selectedImageDate:date,
              scheduledPictureActive:active,scheduledPictureBoundary:active,
              scheduledImageIds:[scheduledId],
              attachments:active?[...fixture.attachments,scheduledMedia]:fixture.attachments,
              headerImageId:scope==='following'&&active?scheduledId:'original-header-00001',
              imageFocus:scope==='following'&&active?'73,18':'50,50',
            }:{})});
        },
        editorSaveEvent: (value)=>{
          window.__saveUploadCalls.push({kind:'save',scope:value.editScope});
          success({saved:true,id:value.editScope==='following'?'new-future-series':
            value.editScope==='series'?'weekly-master':instanceId,
            scope:value.editScope==='following'?'series':value.editScope,
            revision:'new-etag'});
        },
        editorUndoFutureHeaderChange: value=>{
          window.__saveUploadCalls.push({kind:'undo-header',scope:value.editScope,
            eventId:value.eventId,revision:value.eventRevision});
          success({saved:true,effectiveFrom:date,eventId:'weekly-master',undone:true});
        },
        editorSetFutureHeader: value=>{
          window.__saveUploadCalls.push({kind:'existing-header',
            eventId:value.eventId,scope:value.editScope,
            revision:value.eventRevision,imageId:value.headerImageId,focus:value.imageFocus});
          success({saved:true,effectiveFrom:date,eventId:'weekly-master'});
        },
        editorUploadFutureHeader: (form)=>{
          const image=form.querySelector('[name="attachment"]').files[0];
          window.__saveUploadCalls.push({kind:'future-header',
            eventId:form.querySelector('[name="eventId"]').value,
            scope:form.querySelector('[name="editScope"]').value,
            revision:form.querySelector('[name="eventRevision"]').value,
            focus:form.querySelector('[name="imageFocus"]').value,
            name:image?.name,type:image?.type});
          if(!image)failure(new Error('Future header file missing'));
          else success({uploaded:true,effectiveFrom:date,eventId:'weekly-master'});
        },
        editorUploadFile: (form)=>{
          const image=form.querySelector('[name="attachment"]').files[0];
          window.__saveUploadCalls.push({kind:'upload',
            eventId:form.querySelector('[name="eventId"]').value,
            scope:form.querySelector('[name="editScope"]').value,
            name:image?.name,type:image?.type});
          if(!image)failure(new Error('File input missing during upload'));
          else success({uploaded:true,attachmentCount:1});
        },
      };
    }
    window.google={script:{run:runner(()=>{},()=>{})}};
  });
  await savePage.goto(url);
  await savePage.getByText('Google Calendar · editor').waitFor({timeout:15000});
  for(const scope of ['series','following']){
    await savePage.locator('.event-pill').first().click();
    await savePage.locator('#scopeBox').waitFor({state:'visible'});
    await savePage.locator('input[name=scope][value='+scope+']').check();
    // With no unsaved edits, changing scope reloads directly without a
    // confirmation. Wait for the new event scope before attaching a file.
    await savePage.waitForFunction(scope=>
      document.querySelector('input[name=scope][value='+scope+']')?.checked &&
      !document.getElementById('repeat').disabled &&
      document.getElementById('status')?.textContent.includes('Loaded from calendar'),
      scope);
    await savePage.locator('#uploadAttachment').setInputFiles({
      name:'weekly-poster.png',mimeType:'image/png',buffer:tinyPng,
    });
    await savePage.locator('#save').click();
    await savePage.locator('#appConfirmDialog').waitFor({state:'visible'});
    assert.match(await savePage.locator('#appConfirmMessage').textContent(),
      scope==='series'?/all dates, including past ones/:/Earlier dates keep their picture/);
    // Only one confirmation must be required to save and attach the image.
    await savePage.locator('#appConfirmYes').click();
    await savePage.locator('#editorDialog').waitFor({state:'hidden',timeout:12000});
    const calls=await savePage.evaluate(()=>window.__saveUploadCalls.splice(0));
    if(scope==='following'){
      assert.deepEqual(calls.map(c=>c.kind),['future-header'],
        'future-only picture must NOT split the calendar recurrence');
      assert.equal(calls[0].eventId,'weekly-save-instance');
      assert.equal(calls[0].scope,'following');
      assert.equal(calls[0].revision,'etag');
      assert.equal(calls[0].focus,'50,50');
      assert.equal(calls[0].type,'image/png');
    } else {
      assert.deepEqual(calls.map(c=>c.kind),['save','upload'],
        'whole-series save must complete Calendar save followed by file upload');
      assert.equal(calls[0].scope,'series');
      assert.equal(calls[1].eventId,'weekly-master');
      assert.equal(calls[1].scope,'series');
      assert.equal(calls[1].type,'image/png');
      assert.equal(calls[1].name,'weekly-poster.png');
    }
  }
  // Regression for real-world workflow: selecting a photo already attached
  // to the series must not fall through to an unsafe Calendar series split.
  for(const choice of ['existing-gallery-002','none']){
    await savePage.locator('.event-pill').first().click();
    await savePage.locator('#scopeBox').waitFor({state:'visible'});
    await savePage.locator('input[name=scope][value=following]').check();
    await savePage.waitForFunction(()=>
      document.querySelector('input[name=scope][value=following]')?.checked &&
      document.getElementById('status')?.textContent.includes('Loaded from calendar'));
    // With no selected change, Save must not attempt a recurrence split.
    await savePage.locator('#save').click();
    assert.match(await savePage.locator('#status').textContent(),/No changes to save/);
    assert.equal((await savePage.evaluate(()=>window.__saveUploadCalls)).length,0);
    // Error notices deliberately stay open until dismissed. Close before
    // clicking Save, since the notice sits above the editor footer.
    await savePage.locator('#appNoticeClose').click();
    await savePage.locator('input[name=headerMediaSelection][value='+choice+']').check();
    assert.equal(await savePage.locator('#save').textContent(),'Save picture change');
    await savePage.locator('#save').click();
    await savePage.locator('#appConfirmDialog').waitFor({state:'visible'});
    assert.match(await savePage.locator('#appConfirmMessage').textContent(),
      /Earlier dates keep their picture/);
    await savePage.locator('#appConfirmYes').click();
    await savePage.locator('#editorDialog').waitFor({state:'hidden',timeout:12000});
    const calls=await savePage.evaluate(()=>window.__saveUploadCalls.splice(0));
    assert.deepEqual(calls.map(c=>c.kind),['existing-header'],
      'choosing an attached image must not call editorSaveEvent');
    assert.equal(calls[0].eventId,'weekly-save-instance');
    assert.equal(calls[0].scope,'following');
    assert.equal(calls[0].revision,'etag');
    assert.equal(calls[0].imageId,choice);
  }
  // Even without a dated timeline yet, the CURRENT main picture should
  // have a working Stop showing option in future scope. The old UI instead
  // offered Remove, which the backend rejected as unsupported.
  await savePage.locator('.event-pill').first().click();
  await savePage.locator('input[name=scope][value=following]').check();
  await savePage.waitForFunction(()=>
    document.querySelector('input[name=scope][value=following]')?.checked &&
    document.getElementById('status')?.textContent.includes('Loaded from calendar'));
  assert.equal(await savePage.locator('#attachmentList .attachment-item button.attachment-remove')
    .filter({hasText:/^Remove$/}).count(),0);
  await savePage.locator('#attachmentList .attachment-item').first().getByText('Stop showing').click();
  assert.equal(await savePage.locator('#save').textContent(),'Save picture change');
  await savePage.locator('#save').click();
  await savePage.locator('#appConfirmDialog').waitFor({state:'visible'});
  await savePage.locator('#appConfirmYes').click();
  await savePage.locator('#editorDialog').waitFor({state:'hidden',timeout:12000});
  const originalStop=await savePage.evaluate(()=>window.__saveUploadCalls.splice(0));
  assert.deepEqual(originalStop.map(c=>c.kind),['existing-header']);
  assert.equal(originalStop[0].imageId,'none');

  // Scheduled pictures must render for the selected occurrence in EVERY
  // edit scope, not disappear unless the future-only scope is checked.
  await savePage.evaluate(()=>{window.__datedPictureMode=true;window.__datedPicturePast=false});
  for(const scope of ['occurrence','series','following']){
    await savePage.locator('.event-pill').first().click();
    await savePage.locator('#scopeBox').waitFor({state:'visible'});
    if(scope!=='occurrence'){
      await savePage.locator('input[name=scope][value='+scope+']').check();
      await savePage.waitForFunction(scope=>
        document.querySelector('input[name=scope][value='+scope+']')?.checked &&
        document.getElementById('status')?.textContent.includes('Loaded from calendar'),scope);
    }
    assert.equal(await savePage.locator('#previewHeaderImage').isVisible(),true,scope);
    assert.match(await savePage.locator('#previewHeaderImage').getAttribute('src'),/scheduled-header-001/,scope);
    assert.equal(await savePage.locator('#previewHeaderImage').evaluate(el=>el.style.objectPosition),'73% 18%',scope);
    assert.equal(await savePage.locator('#attachmentList .attachment-item').count(),3,scope);
    assert.equal(await savePage.locator('#attachmentList .attachment-item button.attachment-remove')
      .filter({hasText:/^Remove$/}).count(),scope==='following'?0:2,
      'dated images and future-only scopes must not have a non-working Remove attachment action');
    if(scope==='following'){
      assert.equal(await savePage.locator('#attachmentList .undo-dated-picture').isVisible(),true);
      const stop=savePage.locator('#attachmentList .attachment-item').last().getByText('Stop showing');
      await stop.click();
      assert.equal(await savePage.locator('#save').textContent(),'Save picture change');
      assert.equal(await savePage.locator('#previewHeaderImage').isVisible(),false);
      await savePage.locator('#save').click();
      await savePage.locator('#appConfirmYes').click();
      await savePage.locator('#editorDialog').waitFor({state:'hidden',timeout:12000});
      const calls=await savePage.evaluate(()=>window.__saveUploadCalls.splice(0));
      assert.deepEqual(calls.map(x=>x.kind),['existing-header']);
      assert.equal(calls[0].imageId,'none');
    }else{
      assert.equal(await savePage.locator('#imageFocusControls').isVisible(),false);
      await savePage.locator('#closeEditor').click();
    }
  }
  await savePage.locator('.event-pill').first().click();
  await savePage.locator('input[name=scope][value=following]').check();
  await savePage.waitForFunction(()=>document.getElementById('status')?.textContent.includes('Loaded from calendar'));
  await savePage.locator('#attachmentList .undo-dated-picture').click();
  await savePage.locator('#appConfirmDialog').waitFor({state:'visible'});
  await savePage.locator('#appConfirmYes').click();
  const undoCalls=await savePage.evaluate(()=>window.__saveUploadCalls.splice(0));
  assert.deepEqual(undoCalls.map(x=>x.kind),['undo-header']);
  assert.equal(undoCalls[0].scope,'following');
  await savePage.locator('#closeEditor').click();

  // Earlier occurrences must retain their ORIGINAL picture, regardless of
  // whether the user selects the future-only editing scope.
  await savePage.evaluate(()=>{window.__datedPicturePast=true});
  for(const scope of ['occurrence','following']){
    await savePage.locator('.event-pill').first().click();
    if(scope==='following'){
      await savePage.locator('input[name=scope][value=following]').check();
      await savePage.waitForFunction(()=>
        document.querySelector('input[name=scope][value=following]')?.checked &&
        document.getElementById('status')?.textContent.includes('Loaded from calendar'));
    }
    assert.match(await savePage.locator('#previewHeaderImage').getAttribute('src'),/original-header-00001/);
    assert.equal(await savePage.locator('#attachmentList .attachment-item').count(),2,
      'future-only media must not appear on earlier dates');
    await savePage.locator('#closeEditor').click();
  }
  await savePage.close();

  await page.setViewportSize({ width: 390, height: 780 });
  await page.locator('#newEvent').click();
  await assertModal('mobile New event');
  const dialog = await page.locator('#editorDialog').boundingBox();
  assert.ok(dialog.width < 390, 'mobile dialog must fit viewport');
  assert.ok(dialog.height <= 780, 'mobile dialog must not exceed viewport');
  assert.equal(await page.locator('.editor-footer #save').isVisible(),true,'Save action must remain visible on mobile');
  assert.equal(await page.locator('.editor-dialog>.layout').evaluate(el => el.scrollTop),0,
    'opening the mobile editor must reset its scroll position');
  const footerButtons = await page.locator('.editor-footer .btn').evaluateAll(buttons =>
    buttons.map(button => Math.round(button.getBoundingClientRect().top)));
  assert.ok(Math.max(...footerButtons)-Math.min(...footerButtons)<8,
    'mobile Save, Delete and Reset actions should share one row');
  const formPanelSize = await page.locator('.editor-dialog .layout>.panel').first().evaluate(el => ({
    scrollHeight:el.scrollHeight,clientHeight:el.clientHeight,
  }));
  assert.ok(formPanelSize.scrollHeight <= formPanelSize.clientHeight+3,
    'mobile form must expand to contain all editable fields rather than clipping: '+JSON.stringify(formPanelSize));
  await page.screenshot({path:'ui-review/event-manager-editor-mobile.png'});
  assert.deepEqual(errors, [], 'browser must not report runtime errors');
  console.log('PASS: Editor workflow, aligned recurring scope choices, private visibility by scope, mobile modal');
} finally { await browser.close(); }
