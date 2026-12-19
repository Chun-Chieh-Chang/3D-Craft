// await __linkedSketchPattern.run();
// await __linkedSketchPattern.editGroup();
// E2+: two-direction linked pattern through real PropertyManager controls; source edits move actual solver geometry,
// and ADR 0273 post-creation group editing/unlinking/dissolving works live in the Sketch PropertyManager.
const root=new URL(import.meta.url).pathname.replace(/tests\/e2e\/[^/]*$/,'');
await import(`${root}tests/e2e/phase2-assembly.js?`+Date.now());
const H=window.__ui2,{store}=H;
window.__linkedSketchPattern={run:async()=>{
 H.ready();await H.project({'plate.3dbx':`${H.GOLDEN}locating-plate.3dbx`});await H.open('plate.3dbx');
 store.execute({type:'insertFeature',index:store.getState().doc.features.length,feature:{id:'patternSeed',type:'sketch',name:'Pattern seed',suppressed:false,plane:{kind:'datum',name:'plane:front'},entities:[{id:'seedPoint',type:'point',x:30,y:30},{id:'seedCircle',type:'circle',center:'seedPoint',radius:2}],constraints:[{id:'seedFix',type:'fix',point:'seedPoint'},{id:'seedRadius',type:'radius',circle:'seedCircle',value:'2'}]}});
 await H.waitFor(()=>store.getState().result?.frames.has('patternSeed'),20000,'actual sketch');store.beginEdit('patternSeed');await H.waitFor(()=>store.getState().sketchSolve?.geometry.has('seedCircle'),10000,'real circle');
 store.sketcher.select(['seedCircle']);await H.action('草圖','線性草圖陣列');
 const set=async(name,value)=>{const input=document.querySelector(`.property-manager input[name="${name}"]`);H.check(!!input,name+' field');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,String(value));input.dispatchEvent(new Event('input',{bubbles:true}));await H.wait(30);};
 await set('patternX',10);await set('patternY',0);await set('patternCount',1);document.querySelector('input[name="secondDirection"]').click();await H.wait(50);
 await set('pattern2X',0);await set('pattern2Y',8);await set('pattern2Count',1);
 H.check(document.querySelector('input[name="linkCopies"]').checked,'linked copies are explicit and enabled');document.querySelector('button[name="applyTransform"]').click();
 await H.waitFor(()=>store.editedSketch().entities.filter(e=>e.type==='circle').length===4,10000,'four-cell grid');
 H.check(store.editedSketch().constraints.filter(c=>c.type==='patternPoint').length===3,'three persistent copy links');
 store.execute({type:'setDimension',featureId:'patternSeed',constraintId:'seedRadius',value:'4'});store.execute({type:'editSketch',featureId:'patternSeed',place:[{id:'seedPoint',x:35,y:37}]});
 await H.waitFor(()=>[...store.getState().sketchSolve.geometry.values()].filter(g=>g.type==='circle').every(g=>g.r===4&&g.c[0]>=35&&g.c[1]>=37),10000,'actual linked geometry follows radius and seed');
 const circles=[...store.getState().sketchSolve.geometry.values()].filter(g=>g.type==='circle');H.check(circles.length===4,'all four actual circles remain');
 H.check(circles.some(g=>g.c[0]===45&&g.c[1]===45),'second direction reaches expected final cell');
 store.commitEdit();await H.waitFor(()=>!store.getState().rebuilding,20000,'regenerated linked sketch');
 return {pass:true,circles:circles.length};
 },
 editGroup:async()=>{
  H.ready();await H.project({'plate.3dbx':`${H.GOLDEN}locating-plate.3dbx`});await H.open('plate.3dbx');
  store.execute({type:'insertFeature',index:store.getState().doc.features.length,feature:{id:'patternGroupSeed',type:'sketch',name:'Pattern group seed',suppressed:false,plane:{kind:'datum',name:'plane:front'},entities:[{id:'pgSeedPt',type:'point',x:30,y:30},{id:'pgSeedCircle',type:'circle',center:'pgSeedPt',radius:2}],constraints:[{id:'pgFix',type:'fix',point:'pgSeedPt'},{id:'pgRadius',type:'radius',circle:'pgSeedCircle',value:'2'}]}});
  await H.waitFor(()=>store.getState().result?.frames.has('patternGroupSeed'),20000,'group sketch');
  store.beginEdit('patternGroupSeed');
  await H.waitFor(()=>store.getState().sketchSolve?.geometry.has('pgSeedCircle'),10000,'seed circle');
  store.sketcher.select(['pgSeedCircle']);
  await H.action('草圖','線性草圖陣列');
  document.querySelector('button[name="applyTransform"]').click();
  await H.waitFor(()=>store.editedSketch().patterns?.length===1&&store.editedSketch().entities.filter(e=>e.type==='circle').length===4,10000,'linked group created');
  const gid=store.editedSketch().patterns[0].id;
  const slot1CircleId=store.editedSketch().patterns[0].instances[0].entities.find(id=>store.editedSketch().entities.some(e=>e.id===id&&e.type==='circle'));

  const editBtn=document.querySelector(`[data-pattern-edit="${gid}"]`);
  H.check(!!editBtn && editBtn.textContent.trim().length>0,'edit pattern button has visible text');
  editBtn.click();
  await H.waitFor(()=>document.querySelector(`[data-pattern-editor="${gid}"]`),4000,'pattern group editor open');
  const setGroupInput=(name,val)=>{const inp=document.querySelector(`[data-pattern-editor="${gid}"] input[name="${name}"]`);H.check(!!inp,name+' field');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(inp,String(val));inp.dispatchEvent(new Event('input',{bubbles:true}));};
  setGroupInput('groupPatternX',12);
  setGroupInput('groupPatternY',4);
  setGroupInput('groupPatternCount',4);
  await H.wait(50);
  document.querySelector(`[data-pattern-apply="${gid}"]`).click();
  await H.waitFor(()=>store.editedSketch().entities.filter(e=>e.type==='circle').length===5 && store.getState().sketchSolve?.geometry.size>0,10000,'edited group applied');
  H.check(store.editedSketch().patterns[0].instances[0].entities.includes(slot1CircleId),'surviving copy keeps entity id');

  const slot2CircleId=store.editedSketch().patterns[0].instances[1].entities.find(id=>store.editedSketch().entities.some(e=>e.id===id&&e.type==='circle'));
  store.sketcher.select([slot2CircleId]);
  await H.waitFor(()=>document.querySelector(`[data-pattern-unlink="${gid}"]`),4000,'unlink button appears for selected copy');
  document.querySelector(`[data-pattern-unlink="${gid}"]`).click();
  await H.waitFor(()=>store.editedSketch().patterns[0].instances.length===3 && store.editedSketch().patterns[0].skipped?.length===1,6000,'single instance unlinked');

  store.execute({type:'editSketch',featureId:'patternGroupSeed',place:[{id:'pgSeedPt',x:35,y:35}]});
  await H.waitFor(()=>{const g=store.getState().sketchSolve?.geometry.get(slot1CircleId);return g?.type==='circle'&&Math.abs(g.c[0]-47)<1e-4&&Math.abs(g.c[1]-39)<1e-4;},10000,'linked copy tracks moved seed');
  const freedG=store.getState().sketchSolve?.geometry.get(slot2CircleId);
  H.check(freedG?.type==='circle'&&Math.abs(freedG.c[0]-54)<1e-4&&Math.abs(freedG.c[1]-38)<1e-4,'unlinked copy remains fixed');

  document.querySelector(`[data-pattern-dissolve="${gid}"]`).click();
  await H.waitFor(()=>(store.editedSketch().patterns?.length??0)===0,6000,'group dissolved');
  H.check(store.editedSketch().entities.filter(e=>e.type==='circle').length===5,'all circles remain after dissolve');
  store.commitEdit();
  await H.waitFor(()=>!store.getState().rebuilding,20000,'regenerated after group edit');
  return {pass:true,circles:5};
 }};
