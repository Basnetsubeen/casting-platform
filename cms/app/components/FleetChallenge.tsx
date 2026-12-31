import {useEffect,useRef,useState} from "react";

type Widget={
  render:(el:HTMLElement,options:Record<string,unknown>)=>string;
  remove:(id:string)=>void;
};
declare global { interface Window { turnstile?:Widget } }

export function FleetChallenge({siteKey,onToken}:{siteKey:string;onToken:(token:string)=>void}){
  const holder=useRef<HTMLDivElement>(null);
  const [problem,setProblem]=useState(false);
  const [revision,refresh]=useState(0);
  useEffect(()=>{
    let cancelled=false,id:string|undefined;
    const fail=()=>{if(!cancelled){onToken("");setProblem(true);}};
    const timer=setTimeout(fail,20000);
    const script=document.createElement("script");
    const mount=()=>{
      if(cancelled||!holder.current)return;
      clearTimeout(timer);
      if(!window.turnstile)return fail();
      try{
        id=window.turnstile.render(holder.current,{
          sitekey:siteKey,action:"fleet_signin",size:"flexible",retry:"never",
          "response-field":false,"refresh-expired":"manual",
          callback:(value:string)=>{if(!cancelled){setProblem(false);onToken(value);}},
          "error-callback":fail,"expired-callback":fail,"timeout-callback":fail,
        });
      }catch{fail();}
    };
    if(window.turnstile)mount();
    else{
      script.src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async=true;script.onload=mount;script.onerror=fail;document.head.appendChild(script);
    }
    return ()=>{
      cancelled=true;
      clearTimeout(timer);
      if(id!==undefined)window.turnstile?.remove(id);
      script.remove();
    };
  },[siteKey,onToken,revision]);
  return <div>
    <div ref={holder}/>
    {problem&&<p role="alert">Security check expired or unavailable. <button type="button" className="btn" onClick={()=>{
      setProblem(false);onToken("");refresh(n=>n+1);
    }}>Try again</button></p>}
  </div>;
}
