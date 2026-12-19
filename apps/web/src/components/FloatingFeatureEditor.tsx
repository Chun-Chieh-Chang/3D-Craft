import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { t } from '@3db/i18n';
import { store, useStore } from '../state/store';
import { currentTopicId } from '../help/context';
import { openHelp } from '../help/state';
import { ActionIcon } from './ActionIcon';
import { fitCard, placeCard, wishOf, type Room, type Wish } from './floatingPlacement';

/**
 * One editor and one existing history transaction; the canvas remains interactive beside or behind it. Docked (ADR 0300) it fills the right column the
 * page gives it and the graphics area narrows; floating (ADR 0203) it is a card over the graphics area that its title drags.
 */
export function FloatingFeatureEditor({ title, name, kind, action, error, docked = false, children }: { title:string; name:string; kind:string; action:string; error?:string; docked?:boolean; children:ReactNode }) {
  const root=useRef<HTMLDivElement>(null),drag=useRef<{id:number;x:number;y:number;left:number;top:number}|null>(null);
  const [position,setPosition]=useState<{left:number;top:number}|null>(null),[invalid,setInvalid]=useState(false),[applyPending,setApplyPending]=useState(false);
  const rebuilding=useStore(s=>s.rebuilding),serial=useStore(s=>s.documentSerial);
  // What the person chose, kept apart from what the window allows (floatingPlacement.ts): the card goes back when the window grows again (ADR 0300).
  const wanted=useRef<Wish|null>(null);
  const room=():Room|null=>{
    const box=root.current?.getBoundingClientRect();if(!box)return null;
    return{width:innerWidth,height:innerHeight,cardWidth:box.width,cardHeight:box.height,minTop:(document.querySelector('.command-bar')?.getBoundingClientRect().bottom??0)+8,canvasLeft:document.querySelector('.viewport-canvas')?.getBoundingClientRect().left??8};
  };
  /** Shows the card at a position the person put it (first sight, a drag) and takes that as their choice. */
  const choose=(left:number,top:number)=>{const r=room();if(!r)return;const p=fitCard(left,top,r);setPosition(p);wanted.current=wishOf(p,r);};
  useLayoutEffect(()=>{
    const el=root.current;if(!el||docked)return;
    const place=()=>{
      const r=room(),w=wanted.current;if(!r)return;
      if(!w){const box=el.getBoundingClientRect();choose(box.left,box.top);return;} // first sight: where the stylesheet put it (on the right)
      setPosition(placeCard(w,r));
    };
    // the card's own size, and the page's: a size forced on the page (device emulation) changes the layout without a window resize event
    const observer=new ResizeObserver(place);observer.observe(el);observer.observe(document.documentElement);window.addEventListener('resize',place);place();
    return()=>{observer.disconnect();window.removeEventListener('resize',place);};
  },[serial,docked]);
  useEffect(()=>{
    const el=root.current;if(!el)return;
    const check=()=>setInvalid(!!el.querySelector('input.invalid, [aria-invalid="true"]'));
    const observer=new MutationObserver(check);observer.observe(el,{subtree:true,childList:true,attributes:true,attributeFilter:['class','aria-invalid']});check();return()=>observer.disconnect();
  },[]);
  const apply=()=>{
    if(document.activeElement instanceof HTMLElement&&root.current?.contains(document.activeElement))document.activeElement.blur();
    setApplyPending(true);
  };
  useEffect(()=>{
    if(!applyPending||rebuilding)return;
    // Blur may commit an input synchronously and queue a native rebuild before this effect.
    if(store.getState().rebuilding)return;
    setApplyPending(false);
    if(!error&&!invalid&&!root.current?.querySelector('input.invalid,[aria-invalid="true"]'))store.commitEdit();
  },[applyPending,rebuilding,error,invalid]);
  const status=rebuilding?t('pm.previewUpdating'):invalid?t('pm.correctInput'):t('pm.previewLive');
  const state=rebuilding?'busy':invalid||error?'bad':'live';
  const editor=<div ref={root} className={`property-manager parameter-editor ${docked?'docked-parameters':'floating-parameters'}`} data-parameter-editor={docked?'docked':'floating'} data-help={currentTopicId()} role="dialog" aria-label={title}
    style={!docked&&position?{left:position.left,top:position.top,right:'auto'}:undefined}
    onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();store.cancelEdit();}else if(e.key==='Enter'&&!(e.target instanceof HTMLInputElement)&&!(e.target instanceof HTMLSelectElement)&&!(e.target instanceof HTMLButtonElement)){e.preventDefault();e.stopPropagation();apply();}}}>
    <div className={`pm-header${docked?'':' floating-drag'}`} title={docked?undefined:t('pm.dragHint')}
      onPointerDown={e=>{if(docked||e.button!==0||(e.target as HTMLElement).closest('button'))return;const box=root.current!.getBoundingClientRect();e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);drag.current={id:e.pointerId,x:e.clientX,y:e.clientY,left:box.left,top:box.top};}}
      onPointerMove={e=>{const d=drag.current;if(d?.id===e.pointerId)choose(d.left+e.clientX-d.x,d.top+e.clientY-d.y);}}
      onPointerUp={e=>{if(drag.current?.id===e.pointerId)drag.current=null;}} onPointerCancel={()=>{drag.current=null;}}>
      <ActionIcon id={action}/>
      <span className="pm-title"><b>{name}</b><span>{kind}</span></span>
      <button type="button" className="parameter-icon-button" data-action="parameter-help" title={t('helpui.buttonTip')} aria-label={t('helpui.buttonTip')} onClick={()=>openHelp(currentTopicId())}>?</button>
      {/* the other placement; refused while an entry is wrong, as the left-panel switch was, so a half-typed value is not lost in the move */}
      <button type="button" className="parameter-icon-button parameter-place" data-action={docked?'float-parameters':'dock-parameters'} disabled={invalid}
        title={docked?t('pm.floatTip'):t('pm.dockTip')} aria-label={docked?t('pm.float'):t('pm.dock')}
        onClick={()=>store.setOptions({parameterPanel:docked?'float':'right'})}>{docked?'⧉':'⇥'}</button>
    </div>
    <div className="parameter-body">{error&&<p className="pm-message error-text" role="alert">{error}</p>}{children}</div>
    <div className="parameter-footer">
      <span className="parameter-preview" role="status" data-state={state} title={t('pm.liveHint')}><span className="parameter-dot" aria-hidden="true"/>{status}</span>
      <button type="button" className="pm-cancel" title={t('pm.cancel')} onClick={()=>store.cancelEdit()}>{t('pm.cancelLabel')}</button>
      <button type="button" className="pm-ok" disabled={invalid||!!error||rebuilding} title={t('pm.ok')} onPointerDown={e=>e.preventDefault()} onClick={apply}>{t('pm.applyLabel')}</button>
    </div>
  </div>;
  return docked?editor:createPortal(editor,document.body);
}
