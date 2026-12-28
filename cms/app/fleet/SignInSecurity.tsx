import {useEffect,useState} from "react";
import {ArrowRight,Check,ChevronRight,Copy,Link2,Download,KeyRound,RefreshCw,ShieldCheck} from "lucide-react";
import {api} from "../lib/api";
import {useCmsAuth} from "../providers/CmsAuthProvider";
import s from "./signInSecurity.module.css";

const options=[
  {id:"microsoft",name:"Microsoft Entra ID",detail:"Microsoft 365",fields:["TENANT","CLIENT_ID","CLIENT_SECRET","OBJECT_IDS"],guide:"Register a web application for a single Microsoft tenant. Set OBJECT_IDS to a JSON map from invited work email to Entra user object ID. New links require this match, even when the email matches."},
  {id:"google",name:"Google Workspace",detail:"Managed Google accounts",fields:["CLIENT_ID","CLIENT_SECRET","DOMAINS"],guide:"Create a web OAuth client. List the allowed Workspace domains, separated by commas. Personal Gmail accounts are excluded."},
  {id:"jumpcloud",name:"JumpCloud",detail:"OpenID Connect",fields:["REGION","CLIENT_ID","CLIENT_SECRET","DOMAINS","SUBJECTS"],guide:"Create a confidential OIDC application using Client Secret POST. Select US, EU or IN. Assign staff groups and include the email claim."},
  {id:"custom",name:"Another OIDC provider",detail:"Custom work directory",fields:["LABEL","ISSUER","CLIENT_ID","CLIENT_SECRET","DOMAINS","SUBJECTS"],guide:"Use a trusted HTTPS issuer with same-origin discovery endpoints, RS256, PKCE S256 and Client Secret POST. Set the label staff will see at sign-in."},
  {id:"turnstile",name:"Cloudflare Turnstile",detail:"Bot checks",fields:["SITE_KEY","SECRET_KEY"],guide:"Create a managed Turnstile widget for the exact Fleet hostname. Both password and SSO sign-in require a fresh check when enabled."}
];
type Status={origin:string;callback:string|null;turnstile:boolean;configured:{id:string;label:string}[];
  limits:{perSource:number;perMinute:number;parallel:number};
  counters:{limited:number;verified:number;denied:number;unavailable:number}};

export function SignInSecurity(){
  const {token}=useCmsAuth();
  const [data,setData]=useState<Status>(),[problem,error]=useState(false),[version,refresh]=useState(0);
  const [selected,pick]=useState(options[0]),[message,say]=useState("");
  useEffect(()=>{
    if(!token)return;
    const ac=new AbortController();
    error(false);
    api<Status>(token,"/api/fleet/sign-in",{signal:ac.signal}).then(v=>{if(!ac.signal.aborted)setData(v);})
      .catch(()=>{if(!ac.signal.aborted){error(true);setData(undefined);}});
    return ()=>ac.abort();
  },[token,version]);
  const bot=selected.id==="turnstile";
  const registration=data ? (bot ? new URL(data.origin || location.origin).hostname :
    data.callback || location.origin+"/casting-api/api/auth/sso/callback") : "";
  const keys=selected.fields.map(field=>"FLEET_"+(bot?"TURNSTILE":"OIDC_"+selected.id.toUpperCase())+"_"+field);
  function download(){
    const content=["# Supply values in the Fleet secret store. Keep this file private.",
      "FLEET_PUBLIC_URL="+(data?.origin||""),...keys.map(k=>k+"="),""].join("\n");
    const link=document.createElement("a");
    link.href=URL.createObjectURL(new Blob([content],{type:"text/plain"}));
    link.download="fleet-"+selected.id+".env.example";link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  }
  return <div className={s.page}>
    <div className={s.head}><div><h1>Sign-in &amp; SSO</h1><p>Access for Fleet engineers, hotel IT teams and administrators</p></div>
      <button className="fl-btn" onClick={()=>{say("");refresh(n=>n+1);}}><RefreshCw size={16}/> Refresh status</button></div>
    {problem?<p role="alert">Unable to read sign-in settings. Refresh to try again.</p>:!data?<p role="status">Loading sign-in settings…</p>:<>
    <div className={s.summary}><span><ShieldCheck size={21}/> Fleet MFA required</span>
      <span>{data.configured.length} SSO {data.configured.length===1?"provider":"providers"} configured</span><span>Turnstile {data.turnstile?"enabled":"off"}</span>
      <a className={s.invite} href="#users">Manage invitations <ArrowRight size={17} aria-hidden/></a></div>
    <div className={s.layout}>
      <nav aria-label="Sign-in integrations">{options.map(p=>{
        const enabled=p.id==="turnstile"?data.turnstile:data.configured.some(v=>v.id===p.id);
        return <button key={p.id} aria-pressed={selected.id===p.id} onClick={()=>{pick(p);say("");}}>
          <span><b>{p.name}</b><small>{p.detail}</small></span>
          <small>{enabled?"Configured":"Set up"}</small><ChevronRight size={16}/></button>;
      })}</nav>
      <article>
        <h2><KeyRound size={20}/>{selected.name}</h2>
        <p>{selected.guide}</p>
        <strong>{bot?"Widget hostname":"Authorised redirect URI"}{!data.origin&&" · preview"}</strong>
        <div className={s.copy}>
          <Link2 size={18} aria-hidden/>
          <code dir="ltr">{registration}</code>
          <ArrowRight size={16} aria-hidden/>
          <button type="button" className="fl-btn" aria-label="Copy registration value" onClick={async()=>{
            try{await navigator.clipboard.writeText(registration);say("Copied");}
            catch{say("Select the registration value to copy it manually.");}
          }}>
            {message==="Copied"?<Check size={16} aria-hidden/>:<Copy size={16} aria-hidden/>}
            {message==="Copied"?"Copied":"Copy"}
          </button>
        </div>
        <span role="status" className={message==="Copied"?s.srOnly:undefined}>{message}</span>
        {!data.origin&&<p>Set FLEET_PUBLIC_URL to the public HTTPS origin before registration.</p>}
        {!bot&&<p>Invite each work email in Users and assign the correct hotel scope. The first successful link binds the directory identity. Fleet still requires MFA.</p>}
        {["custom","jumpcloud"].includes(selected.id)&&<p>Allow only approved domains. For directories without verified email, set SUBJECTS to a JSON map from invited email to directory subject ID.</p>}
        <details><summary>Configuration keys</summary><pre>{["FLEET_PUBLIC_URL",...keys].join("\n")}</pre></details>
        <p>Supply the values through your Fleet server’s secret store and restart the API. Test a second administrator before disabling any password sign-in.</p>
        <button className="fl-btn fl-primary" onClick={download}><Download size={16}/> Download setup template</button>
      </article>
    </div>
    <article><h2>Sign-in traffic</h2><p>Since this API process started. Refresh to update the counters.</p>
      <div className={s.metrics}>{[["Rate limited",data.counters.limited],["Checks passed",data.counters.verified],
        ["Challenges denied",data.counters.denied],["Verification errors",data.counters.unavailable]].map(([name,n])=><span key={name}>{name}<b>{n}</b></span>)}</div>
      <p>Per minute, up to {data.limits.perSource} requests per identified source and {data.limits.perMinute} per API process. Up to {data.limits.parallel} concurrent requests.</p>
      <p>Upstream DDoS protection and firewall policy are managed separately.</p>
    </article></>}
  </div>;
}
