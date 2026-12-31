import {useEffect,useRef} from "react";
import type {PublicAnnouncement} from "../types/tvHome";
import {getToken,roomFetch} from "./roomTv";

// Count only a foreground banner that remains at least half visible for one
// second. A home response alone (or an editor preview) is never a receipt.
export function useBannerReceipts(items:PublicAnnouncement[],preview:boolean){
  const ref=useRef<HTMLDivElement>(null);
  const recorded=useRef(new Set<string>());
  useEffect(()=>{
    const root=ref.current;
    if(!root || preview || new URLSearchParams(location.search).get("preview")==="1" || typeof IntersectionObserver==="undefined")return;
    let token:string|null;
    try{token=getToken()}catch{return}
    if(!token)return;
    const timers=new Map<Element,number>();
    const clear=(el:Element)=>{window.clearTimeout(timers.get(el));timers.delete(el)};
    const observer=new IntersectionObserver(entries=>{
      for(const entry of entries){
        const el=entry.target;
        clear(el);
        if(document.hidden || !entry.isIntersecting || entry.intersectionRatio<0.5)continue;
        const item=items[Array.prototype.indexOf.call(root.children,el)];
        if(!item?.updatedAt)continue;
        const key=item.id+"/"+item.updatedAt;
        if(recorded.current.has(key))continue;
        timers.set(el,window.setTimeout(async()=>{
          timers.delete(el);
          if(document.hidden || !el.isConnected || !el.getClientRects().length)return;
          try{
            if(getToken()!==token)return;
            const res=await roomFetch("/api/tv/announcement-receipt",{method:"POST",headers:{"Content-Type":"application/json"},
              body:JSON.stringify({id:item.id,version:item.updatedAt})});
            if(res.ok)recorded.current.add(key);
          }catch{ /* A later home refresh can retry. */ }
        },1000));
      }
    },{threshold:[0,0.5]});
    function watch(){
      observer.disconnect();
      timers.forEach((_,el)=>clear(el));
      if(!document.hidden && root) Array.from(root.children).forEach(el=>observer.observe(el));
    }
    watch();
    document.addEventListener("visibilitychange",watch);
    return ()=>{document.removeEventListener("visibilitychange",watch);observer.disconnect();timers.forEach((_,el)=>clear(el))};
  },[items,preview]);
  return ref;
}
