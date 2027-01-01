const {test,expect}=require('@playwright/test');const path=require('node:path');const fs=require('node:fs');const {pathToFileURL}=require('node:url');
test.beforeEach(async({page})=>{page.audioErrors=[];page.on('console',message=>{if(message.type()==='error')page.audioErrors.push(message.text());});});
const {parseMidi}=require('midi-file');const {makeWav}=require('../fixtures.cjs');
const file=name=>pathToFileURL(path.join(__dirname,'../../dist',name)).href;
const upload=async(page,buffer,name='C4.wav')=>{await page.locator('#audioFile').setInputFiles({name,mimeType:'audio/wav',buffer});};
const phase=async(page,value)=>{await page.waitForFunction(expected=>document.body.dataset.phase===expected||document.body.dataset.phase==='error',value,{timeout:90000});expect(await page.locator('body').getAttribute('data-phase'),(await page.locator('#statusHint').textContent())+' '+page.audioErrors.join(' | ')).toBe(value);};
async function open(page,variant='index.html'){await page.goto(file(variant));await expect(page.locator('#audioFile')).toBeVisible();}
function midiNotes(bytes){const midi=parseMidi(bytes);let tick=0;const starts=new Map(),notes=[];for(const e of midi.tracks[1]){tick+=e.deltaTime;if(e.type==='noteOn'){if(!starts.has(e.noteNumber))starts.set(e.noteNumber,[]);starts.get(e.noteNumber).push(tick);}if(e.type==='noteOff')notes.push({pitch:e.noteNumber,start:starts.get(e.noteNumber).shift()/960,end:tick/960,channel:e.channel});}return {midi,notes};}
for(const variant of ['index.html','index.self-extract.html'])test(`${variant}: offline real inference and downloaded MIDI readback`,async({page,context},testInfo)=>{
 const requests=[],errors=[];page.on('request',r=>{if(/^https?:/.test(r.url()))requests.push(r.url());});page.on('pageerror',e=>errors.push(e.message));await context.setOffline(true);await open(page,variant);
 await upload(page,makeWav());await phase(page,'ready');await page.locator('#analyzeButton').click();await phase(page,'result');
 await expect(page.locator('#noteRows')).toContainText('C4 (60)');await page.locator('#outputFilename').fill('私のメロディー.mid');
 const downloadPromise=page.waitForEvent('download');await page.locator('#downloadButton').click();const download=await downloadPromise;expect(download.suggestedFilename()).toBe('私のメロディー.mid');
 const bytes=fs.readFileSync(await download.path()),{midi,notes}=midiNotes(bytes);expect(midi.header.format).toBe(1);expect(midi.header.numTracks).toBe(2);expect(notes.some(n=>n.pitch===60&&Math.abs(n.start-.25)<.05&&Math.abs(n.end-2.25)<.05)).toBeTruthy();
 const rendered=await page.locator('#noteRows .note-row').evaluateAll(rows=>rows.map(row=>Array.from(row.children,x=>x.textContent)));
 expect(notes.length).toBe(rendered.length);for(const row of rendered){const pitch=Number(row[0].match(/\((\d+)\)/)[1]);expect(notes.some(n=>n.pitch===pitch&&Math.abs(n.start-Number(row[1]))<.002&&Math.abs(n.end-Number(row[2]))<.002)).toBeTruthy();}
 await testInfo.attach('downloaded-midi',{body:bytes,contentType:'audio/midi'});expect(requests).toEqual([]);expect(errors).toEqual([]);
 if(variant==='index.html'){await page.setViewportSize({width:1360,height:900});await page.screenshot({path:testInfo.outputPath('desktop-result.png'),fullPage:false});await page.locator('#languageButton').click();await page.screenshot({path:testInfo.outputPath('desktop-result-alternate-language.png'),fullPage:false});}
 await page.reload();await phase(page,'empty');await expect(page.locator('#downloadButton')).toBeDisabled();
});
test('silence, corrupt input, duration boundaries and retry',async({page})=>{
 await open(page);await upload(page,makeWav({notes:[],duration:1}),'silence.wav');await phase(page,'ready');await page.locator('#analyzeButton').click();await phase(page,'no-notes');await expect(page.locator('#downloadButton')).toBeDisabled();
 // A valid zero-note source must survive subsequent invalid file choices.
 for(const duration of [.4,60.1]){await upload(page,makeWav({duration,notes:[],sampleRate:8000}));await phase(page,'no-notes');await expect(page.locator('#inputError')).toContainText(/0.5/);}
 await upload(page,Buffer.from('not an audio file'),'broken.wav');await phase(page,'no-notes');await expect(page.locator('#inputError')).toBeVisible();
 await expect(page.locator('#sourceName')).toHaveText('silence.wav');
 // The contract is decoded duration: avoid a source-rate conversion rounding this boundary below 0.5 s.
 const nativeRate=await page.evaluate(async()=>{const context=new AudioContext();const rate=context.sampleRate;await context.close();return rate;});
 await upload(page,makeWav({duration:.5,notes:[],sampleRate:nativeRate,channels:2}),'retry.wav');await phase(page,'ready');await expect(page.locator('#sourceMeta')).toContainText('0.50');
});
test('cancel during inference, change source, reject stale result and repeated clicks',async({page})=>{
 await open(page);await upload(page,makeWav({duration:10,notes:[{pitch:60,start:.25,end:9.75}]}),'old.wav');await phase(page,'ready');await page.locator('#analyzeButton').dblclick();await phase(page,'analyzing');
 await page.locator('#cancelButton').click();await phase(page,'cancelled');await expect(page.locator('#downloadButton')).toBeDisabled();
 await page.locator('#analyzeButton').click();await phase(page,'analyzing');await upload(page,makeWav({duration:1,notes:[]}),'replacement.wav');await phase(page,'ready');await expect(page.locator('#sourceName')).toHaveText('replacement.wav');
 await page.locator('#analyzeButton').click();await phase(page,'no-notes');await expect(page.locator('#downloadButton')).toBeDisabled();
});
test('invalid replacement preserves result; reset cancellation and language keep state',async({page},testInfo)=>{
 await open(page);
 const oversized=testInfo.outputPath('oversized.wav'),fd=fs.openSync(oversized,'w');fs.ftruncateSync(fd,50*1024*1024+1);fs.closeSync(fd);
 const error=page.locator('#inputError'),language=page.locator('#languageButton');
 const limit='Choose a file of 50 MiB or less.',limitJa='50 MiB以下のファイルを選んでください。';
 try{
  await page.locator('#audioFile').setInputFiles(oversized);await phase(page,'empty');
  await expect(error).toHaveText(limit);await language.click();await expect(error).toHaveText(limitJa);
  await upload(page,makeWav());await phase(page,'ready');await expect(error).toBeHidden();
  await page.locator('#audioFile').setInputFiles(oversized);await expect(error).toHaveText(limitJa);
  await page.locator('#analyzeButton').click();await phase(page,'result');const count=await page.locator('#noteCount').textContent();
  await page.locator('#audioFile').setInputFiles(oversized);await phase(page,'result');
  await expect(error).toHaveText(limitJa+'前の結果は保持しています。');
  await language.click();await expect(error).toHaveText(limit+' The previous result has been kept.');
  await expect(page.locator('#downloadButton')).toBeEnabled();await expect(page.locator('#noteCount')).toHaveText(count);
 }finally{fs.unlinkSync(oversized);}
 await page.locator('#resetButton').click();await page.locator('#appConfirmCancel').click();await phase(page,'result');
 await page.locator('#resetButton').click();await page.locator('#appConfirmOk').click();await phase(page,'empty');
});
test('replacing unedited notes asks first and Cancel preserves the source, notes and history',async({page})=>{
 await open(page);await upload(page,makeWav(),'original.wav');await phase(page,'ready');
 await page.locator('#analyzeButton').click();await phase(page,'result');
 const next=makeWav({duration:1,notes:[]}),rows=await page.locator('#noteRows').textContent();
 await page.locator('#outputFilename').fill('my-notes');
 await upload(page,next,'next.wav');
 await expect(page.locator('#appConfirmTitle')).toHaveText('Replace the current audio?');
 await page.keyboard.press('Escape');
 await expect(page.locator('#sourceName')).toHaveText('original.wav');await expect(page.locator('#noteRows')).toHaveText(rows);
 await expect(page.locator('#outputFilename')).toHaveValue('my-notes');await expect(page.locator('#downloadButton')).toBeEnabled();
 await page.locator('#pitchUp').click();await page.locator('#undoNoteButton').click();
 await expect(page.locator('#noteDirty')).toBeHidden();
 const transfer=await page.evaluateHandle(bytes=>{
  const dt=new DataTransfer();dt.items.add(new File([new Uint8Array(bytes)],'next.wav',{type:'audio/wav'}));return dt;
 },Array.from(next));
 await page.locator('#dropZone').dispatchEvent('drop',{dataTransfer:transfer});await transfer.dispose();
 await page.locator('#appConfirmCancel').click();await phase(page,'result');
 await page.locator('#redoNoteButton').click();await expect(page.locator('#editPitch')).toHaveValue('C♯4');
 await upload(page,next,'next.wav');await expect(page.locator('#appConfirmTitle')).toHaveText('Discard unsaved note edits?');
 await page.locator('#appConfirmCancel').click();await page.locator('#undoNoteButton').click();
 await expect(page.locator('#noteRows')).toHaveText(rows);
 await upload(page,next,'next.wav');await page.locator('#appConfirmOk').click();await phase(page,'ready');
 await expect(page.locator('#sourceName')).toHaveText('next.wav');await expect(page.locator('#noteRows')).toBeEmpty();
 await expect(page.locator('#redoNoteButton')).toBeDisabled();await expect(page.locator('#downloadButton')).toBeDisabled();
});
test('decode failure after confirming replacement retains edited notes and source',async({page})=>{
 await open(page);await upload(page,makeWav(),'kept.wav');await phase(page,'ready');
 await page.locator('#analyzeButton').click();await phase(page,'result');
 await page.locator('#pitchUp').click();
 const pitch=await page.locator('#editPitch').inputValue(),count=await page.locator('#noteCount').textContent();
 for(const bad of [
  {name:'broken.wav',buffer:Buffer.from('not audio')},
  {name:'too-short.wav',buffer:makeWav({duration:.4,notes:[],sampleRate:8000})}
 ]){
  await upload(page,bad.buffer,bad.name);await expect(page.locator('#appConfirmDialog')).toBeVisible();
  await page.locator('#appConfirmOk').click();
  await phase(page,'result');
  await expect(page.locator('#sourceName')).toHaveText('kept.wav');
  await expect(page.locator('#inputError')).toBeVisible();
  await expect(page.locator('#editPitch')).toHaveValue(pitch);
  await expect(page.locator('#noteCount')).toHaveText(count);
  await expect(page.locator('#noteDirty')).toBeVisible();
  await expect(page.locator('#downloadButton')).toBeEnabled();
 }
 await upload(page,makeWav({duration:1,notes:[]}),'accepted.wav');
 await page.locator('#appConfirmOk').click();await phase(page,'ready');
 await expect(page.locator('#sourceName')).toHaveText('accepted.wav');
 await expect(page.locator('#noteDirty')).toBeHidden();
});
test('reset dialog cancellation during analysis does not strand job',async({page})=>{
 await open(page);await upload(page,makeWav());await phase(page,'ready');await page.locator('#analyzeButton').click();await phase(page,'analyzing');await page.locator('#resetButton').click();await page.locator('#appConfirmCancel').click();await phase(page,'result');
});
for(const variant of ['index.html','index.self-extract.html'])test(`${variant}: compact mobile drop accepts another file and reset restores intro`,async({page})=>{
 await page.setViewportSize({width:390,height:720});await open(page,variant);
 await expect(page.locator('.page-intro')).toBeVisible();
 const before=await page.locator('#dropZone').boundingBox();
 await upload(page,makeWav({duration:1}),'first.wav');await phase(page,'ready');
 await expect(page.locator('.page-intro')).not.toBeVisible();
 await expect(page.locator('#sourceInfo')).toBeVisible();
 await expect(page.locator('#sourceName')).toHaveText('first.wav');
 await expect(page.locator('#dropZone')).toHaveClass(/is-compact/);
 const source=await page.locator('#sourceInfo').boundingBox(),drop=await page.locator('#dropZone').boundingBox();
 expect(source.y+source.height).toBeLessThan(drop.y);
 expect(drop.height).toBeLessThan(before.height);
 await expect(page.locator('#dropZone label')).toContainText(/another|別の/);
 await expect(page.locator('#audioFile')).toHaveCSS('clip-path','inset(50%)');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 // The visible label still opens the native picker when the filename field is visually hidden.
 const chooserPromise=page.waitForEvent('filechooser');
 await page.locator('#dropZone label').click();
 const chooser=await chooserPromise;
 await chooser.setFiles({name:'picker-replacement.wav',mimeType:'audio/wav',buffer:makeWav({duration:1.2})});
 await phase(page,'ready');
 await expect(page.locator('#sourceName')).toHaveText('picker-replacement.wav');
 const data=await page.evaluateHandle(bytes=>{const dt=new DataTransfer();dt.items.add(new File([new Uint8Array(bytes)],'replacement.wav',{type:'audio/wav'}));return dt;},Array.from(makeWav({duration:1.5})));
 await page.locator('#dropZone').dispatchEvent('drop',{dataTransfer:data});await data.dispose();await phase(page,'ready');
 await expect(page.locator('#sourceName')).toHaveText('replacement.wav');
 await page.locator('#resetButton').click();await page.locator('#appConfirmOk').click();await phase(page,'empty');
 await expect(page.locator('.page-intro')).toBeVisible();
 await expect(page.locator('#dropZone')).not.toHaveClass(/is-compact/);
});
test('phone header scrolls away while mobile tabs stay fixed and desktop header remains sticky',async({page})=>{
 await page.setViewportSize({width:390,height:650});await open(page);
 await upload(page,makeWav({duration:1}),'mobile-scroll.wav');await phase(page,'ready');
 await expect(page.locator('.app-header')).toHaveCSS('position','static');
 await page.evaluate(()=>window.scrollTo({top:400,behavior:'instant'}));
 await expect.poll(()=>page.locator('.app-header').evaluate(el=>el.getBoundingClientRect().bottom)).toBeLessThan(0);
 await expect(page.locator('#mobileBottomBar')).toBeVisible();
 await page.locator('[data-mobile-key="notes"]').click();
 await expect(page.locator('#reviewCard')).toBeVisible();
 await expect.poll(()=>page.locator('#reviewCard').evaluate(el=>el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(0);
 await expect.poll(()=>page.locator('#reviewCard').evaluate(el=>el.getBoundingClientRect().top)).toBeLessThan(40);
 await page.setViewportSize({width:1360,height:650});
 await expect(page.locator('.app-header')).toHaveCSS('position','sticky');
 await page.evaluate(()=>window.scrollTo({top:400,behavior:'instant'}));
 await expect.poll(()=>page.locator('.app-header').evaluate(el=>el.getBoundingClientRect().top)).toBe(0);
});
async function expectMobileResult(page){
 await expect(page.locator('[data-mobile-key="notes"]')).toHaveAttribute('aria-current','page');
 await expect.poll(()=>page.evaluate(()=>{
  const note=document.querySelector('#pianoRoll .selected')?.getBoundingClientRect();
  return !!note&&note.top>=0&&note.bottom<=document.querySelector('#mobileBottomBar').getBoundingClientRect().top;
 })).toBe(true);
}
test('Analyze and progress are in view, and phones open Notes only for a nonempty result',async({page,context})=>{
 await context.setOffline(true);await page.setViewportSize({width:1360,height:900});await open(page);
 await upload(page,makeWav({duration:1,notes:[]}),'silence.wav');await phase(page,'ready');
 for(const [width,height] of [[1360,900],[390,720]]){
  await page.setViewportSize({width,height});
  for(let i=0;i<2;i++){
   expect(await page.evaluate(()=>scrollY)).toBe(0);
   await expect(page.locator('#analyzeButton')).toBeInViewport({ratio:1});
   await expect(page.locator('.status-panel')).toBeInViewport({ratio:1});
   if(width===390){
    const status=await page.locator('.status-panel').boundingBox(),bar=await page.locator('#mobileBottomBar').boundingBox();
    expect(status.y+status.height).toBeLessThan(bar.y);
   }
   await page.locator('#languageButton').click();
  }
 }
 await page.locator('#analyzeButton').click();await phase(page,'no-notes');
 await expect(page.locator('[data-mobile-key="input"]')).toHaveAttribute('aria-current','page');
 await upload(page,makeWav());await phase(page,'ready');
 await page.locator('#analyzeButton').click();await expect(page.locator('#progressBar')).toBeInViewport();
 await phase(page,'result');await expectMobileResult(page);
 await expect(page.locator('#reviewTitle')).toBeFocused();
 await page.locator('[data-mobile-key="input"]').click();
 await page.locator('#analyzeButton').click();await page.locator('#cancelButton').click();await phase(page,'result');
 await expect(page.locator('[data-mobile-key="input"]')).toHaveAttribute('aria-current','page');
 expect(page.audioErrors).toEqual([]);
});
test('320px bilingual layout, help scroll, keyboard and stereo input',async({page},testInfo)=>{
 await page.setViewportSize({width:320,height:640});await open(page);await upload(page,makeWav({sampleRate:48000,channels:2}), '長いファイル名'.repeat(12)+'.wav');await phase(page,'ready');
 // Establish a desktop viewport, then analyze while that same Notes view is hidden.
 await page.setViewportSize({width:1360,height:900});await expect(page.locator('#waveform text').first()).toBeVisible();await page.setViewportSize({width:320,height:640});
 for(let i=0;i<2;i++){
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();await page.locator('#helpButton').click();await expect(page.locator('#helpDialog')).toBeVisible();await page.locator('#licensesDetails').scrollIntoViewIfNeeded();await page.keyboard.press('Escape');await expect(page.locator('#helpDialog')).not.toBeVisible();await page.locator('#languageButton').click();
 }
 await page.locator('#analyzeButton').focus();await page.keyboard.press('Enter');await phase(page,'result');
 await expectMobileResult(page);await expect(page.locator('#pianoScroll')).toBeFocused();
 await page.locator('[data-mobile-key="export"]').click();await expect(page.locator('#noteRows')).toContainText('C4 (60)');
 await page.screenshot({path:testInfo.outputPath('mobile-result.png'),fullPage:true});
 // A hidden Notes page must also recover its selected pitch when returning to desktop.
 await page.setViewportSize({width:1360,height:900});
 await expect.poll(()=>page.locator('#pianoRoll [data-pitch="60"]').first().evaluate(note=>{const n=note.getBoundingClientRect(),v=document.querySelector('#pianoScroll').getBoundingClientRect();return n.top>=v.top&&n.bottom<=v.bottom;})).toBe(true);
});

test('BFCache lifecycle keeps completed MIDI and cancels interrupted analysis coherently',async({page})=>{
 await open(page);await upload(page,makeWav());await phase(page,'ready');await page.locator('#analyzeButton').click();await phase(page,'result');
 const count=await page.locator('#noteCount').textContent();
 const notesBefore=await page.locator('#pianoRoll [data-note-id]').evaluateAll(nodes=>nodes.map(n=>[n.dataset.noteId,n.dataset.pitch,n.dataset.start,n.dataset.end]));
 await page.evaluate(()=>{dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));});
 await phase(page,'result');await expect(page.locator('#noteCount')).toHaveText(count);await expect(page.locator('#downloadButton')).toBeEnabled();
 const saved=page.waitForEvent('download');await page.locator('#downloadButton').click();expect(midiNotes(fs.readFileSync(await (await saved).path())).notes.length).toBe(Number(count));
 await page.locator('#analyzeButton').click();await phase(page,'analyzing');
 await page.evaluate(()=>{dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));});
 // v0.5 commits new results only after successful analysis; BFCache interruption keeps the completed result.
 await phase(page,'result');await expect(page.locator('#analyzeButton')).toBeEnabled();await expect(page.locator('#downloadButton')).toBeEnabled();await expect(page.locator('#noteCount')).toHaveText(count);
 expect(await page.locator('#pianoRoll [data-note-id]').evaluateAll(nodes=>nodes.map(n=>[n.dataset.noteId,n.dataset.pitch,n.dataset.start,n.dataset.end]))).toEqual(notesBefore);
 const restored=page.waitForEvent('download');await page.locator('#downloadButton').click();expect(midiNotes(fs.readFileSync(await (await restored).path())).notes.length).toBe(Number(count));
});
test('MP3 decoding and drag-and-drop use the same real inference path',async({page})=>{
 await open(page);const buffer=fs.readFileSync(path.join(__dirname,'../fixtures/c4.mp3'));
 const data=await page.evaluateHandle(bytes=>{const transfer=new DataTransfer();transfer.items.add(new File([new Uint8Array(bytes)],'drop-C4.mp3',{type:'audio/mpeg'}));return transfer;},Array.from(buffer));
 await page.locator('#dropZone').dispatchEvent('drop',{dataTransfer:data});await data.dispose();await phase(page,'ready');await expect(page.locator('#sourceName')).toHaveText('drop-C4.mp3');
 await page.locator('#analyzeButton').click();await phase(page,'result');await expect(page.locator('#noteRows')).toContainText('C4 (60)');
});
test('synthetic melody preserves distinct pitches and note time order',async({page})=>{
 await open(page);await upload(page,makeWav({duration:3.5,notes:[{pitch:60,start:.25,end:.95},{pitch:62,start:1.2,end:1.9},{pitch:64,start:2.15,end:3}]}),'melody.wav');await phase(page,'ready');await page.locator('#analyzeButton').click();await phase(page,'result');
 const rows=await page.locator('#noteRows').textContent();for(const pitch of ['C4 (60)','D4 (62)','E4 (64)'])expect(rows).toContain(pitch);
 const saved=page.waitForEvent('download');await page.locator('#downloadButton').click();const {notes}=midiNotes(fs.readFileSync(await (await saved).path()));
 for(const expected of [{pitch:60,start:.25},{pitch:62,start:1.2},{pitch:64,start:2.15}])expect(notes.some(n=>n.pitch===expected.pitch&&Math.abs(n.start-expected.start)<.07)).toBeTruthy();
});

test('help and reset dialogs freeze the background and restore scroll on every close path',async({page},testInfo)=>{
 await open(page);await upload(page,makeWav());await phase(page,'ready');
 await require('./dialog-check.cjs').checkModalScroll(page,testInfo);
});

for(const variant of ['index.html','index.self-extract.html'])test(`${variant}: v0.2 timeline, original/synth transport and unchanged MIDI`,async({page,context},testInfo)=>{
 await context.setOffline(true);await open(page,variant);await upload(page,makeWav({sampleRate:48000,channels:2}));await phase(page,'ready');await expect(page.locator('#playbackMode option[value="synth"]')).toHaveJSProperty('disabled',true);
 await page.locator('#analyzeButton').click();await phase(page,'result');await require('./review-check.cjs').checkReview(page,testInfo);
 const saved=page.waitForEvent('download');await page.locator('#downloadButton').click();const {notes}=midiNotes(fs.readFileSync(await (await saved).path()));expect(notes.some(n=>n.pitch===60&&Math.abs(n.start-.25)<.05&&Math.abs(n.end-2.25)<.05)).toBeTruthy();
 await page.locator('#playButton').click();await expect(page.locator('#reviewCard')).toHaveAttribute('data-playback','playing');await upload(page,makeWav({duration:1,notes:[]}),'new.wav');
 await page.locator('#appConfirmOk').click();await phase(page,'ready');await expect(page.locator('#reviewCard')).toHaveAttribute('data-playback','stopped');await expect(page.locator('#reviewCard')).toHaveAttribute('data-active-sources','0');await expect(page.locator('#pianoRoll [data-note-id]')).toHaveCount(0);await expect(page.locator('#downloadButton')).toBeDisabled();
 await page.locator('#playButton').click();await expect(page.locator('#reviewCard')).toHaveAttribute('data-playback','playing');await page.evaluate(()=>dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));await expect(page.locator('#reviewCard')).toHaveAttribute('data-playback','paused');await expect(page.locator('#reviewCard')).toHaveAttribute('data-active-sources','0');
 await page.reload();await phase(page,'empty');await expect(page.locator('#playButton')).toBeDisabled();expect(page.audioErrors).toEqual([]);
});

test('real OfflineAudioContext renders synth pitch and exact note end',async({page})=>{
 await open(page);const rendered=await page.evaluate(async()=>{
  const audio=new OfflineAudioContext(1,55125,44100),context={get currentTime(){return audio.currentTime;},state:'running',destination:audio.destination,createGain:()=>audio.createGain(),createOscillator:()=>audio.createOscillator(),close:()=>Promise.resolve()};
  const player=AudioMidiPlayback.createPlayer({createContext:()=>context});try{player.load(audio.createBuffer(2,55125,44100),[{pitchMidi:69,startSeconds:0,endSeconds:1,velocity:96}]);player.setMode('synth');await player.play();const data=(await audio.startRendering()).getChannelData(0);let crossings=0,peak=0,tail=0;for(let i=4410;i<39690;i++){if(data[i-1]<=0&&data[i]>0)crossings++;peak=Math.max(peak,Math.abs(data[i]));}for(let i=44541;i<data.length;i++)tail=Math.max(tail,Math.abs(data[i]));return {frequency:crossings/.8,peak,tail};}finally{player.dispose();}
 });expect(rendered.frequency).toBeCloseTo(440,0);expect(rendered.peak).toBeGreaterThan(.02);expect(rendered.peak).toBeLessThan(.1);expect(rendered.tail).toBeLessThan(.000001);
});
