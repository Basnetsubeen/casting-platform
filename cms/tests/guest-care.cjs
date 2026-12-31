// Run from the repository root against the local production GUI. All API
// traffic is intercepted and handled by a disposable Fastify/Prisma fixture.
const assert=require("node:assert/strict");
const { createRequire }=require("node:module");
const backend=createRequire(process.cwd()+"/backend/package.json");
backend("tsx/cjs");
const {chromium}=require("playwright-core");
const {PrismaClient}=backend("@prisma/client");
const {Experience}=backend("./src/alerts/experience.ts");
const {registerGuestCare}=backend("./src/alerts/guest-care.ts");
const {buildTestApp}=backend("./test/helpers.ts");

async function main(){
  const url=new URL(process.env.FLEET_SCOPE_TEST_URL);
  const origin=new URL(process.env.CARE_GUI);
  assert.equal(url.hostname,"127.0.0.1");
  assert.equal(url.pathname,"/fleet_scope_test");
  assert.equal(origin.hostname,"127.0.0.1");
  assert.equal(process.env.DISPOSABLE_CARE_TEST,"1");
  const db=new PrismaClient({datasourceUrl:url.href});
  const x=new Experience();
  const {app,tokenFor}=await buildTestApp(a=>registerGuestCare(a,db,x,()=>({
    at:Date.now(),stale:false,services:[{id:"casting-proxy",name:"Cast discovery",state:"down",detail:"private"}]
  }),()=>[]));
  const browser=await chromium.launch({channel:"chrome"});
  try{
    assert.equal(await db.room.count(),0);
    for(const roomNumber of ["201","202"]){
      await db.room.create({data:{roomNumber,stayId:"stay-"+roomNumber,chromecastIp:"192.0.2."+roomNumber,pairingCode:"1234",pairingCodeUntil:new Date()}});
      x.begin("cast",roomNumber,undefined,roomNumber,undefined,"stay-"+roomNumber);
      x.finish("cast",roomNumber,false);
    }
    for(const id of ["wifi","iptv","room"]){
      x.begin(id,id,undefined,"201",undefined,"stay-201");
      if(id==="iptv")x.markRetried(id,id);
      x.finish(id,id);
    }
    const {token:initial}=await tokenFor("IT_TECHNICIAN");
    const token=app.jwt.sign(app.jwt.verify(initial),{expiresIn:300});
    const page=await browser.newPage({viewport:{width:1440,height:960}});
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    page.setDefaultTimeout(8000);
    await page.addInitScript(value=>sessionStorage.setItem("cms.adminToken",value),token);
    await page.route("**/*",async route=>{
      const req=route.request(), u=new URL(req.url());
      if(u.origin!==origin.origin)return route.abort();
      if(!u.pathname.startsWith("/casting-api/"))return route.continue();
      const path=u.pathname.slice("/casting-api".length);
      if(path==="/api/auth/me")return route.fulfill({json:{id:"demo",username:"tester",displayName:"Tester",role:"IT_TECHNICIAN",permissions:["devices.view","network.manage","system.view"]}});
      if(path!=="/api/ops/guest-care")return route.fulfill({status:404,json:{}});
      const result=await app.inject({url:path+u.search,headers:{authorization:req.headers().authorization}});
      return route.fulfill({status:result.statusCode,json:result.json()});
    });
    const button=name=>page.getByRole("button",{name,exact:true});
    try{
      await page.goto(new URL("/rooms/troubleshoot",origin).href);
      await page.getByRole("button",{name:/Room 201 · Casting/}).click();
      await page.getByText("Likely cause",{exact:true}).waitFor();
      await page.getByText("Recovered",{exact:true}).waitFor();
      await page.getByText(/2 rooms affected/).first().waitFor();
      assert.equal(await page.locator('a[href="/casting/troubleshoot?room=201"]').count(),1);
      await button("IPTV timeline").click();
      await page.getByText("Player start",{exact:true}).waitFor();
      assert.equal(await page.getByText("Device state",{exact:true}).count(),0);
      await button("Show all").click();
      for(const width of [1440,810,390]){
        await page.setViewportSize({width,height:960});
        await page.evaluate(()=>window.scrollTo({top:0,behavior:"instant"}));
        await page.waitForTimeout(350);
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"overflow "+width);
        if(process.env.SCREEN_DIR)await page.screenshot({path:process.env.SCREEN_DIR+"/care-"+width+".png",fullPage:true});
      }
      await page.getByLabel("Room number",{exact:true}).fill("202");
      await button("Diagnose").click();
      await page.getByText(/Room 202 · \d/).waitFor();
      assert.equal(await page.getByText("Recovered",{exact:true}).count(),0);
      await db.room.update({where:{roomNumber:"202"},data:{stayId:"next"}});
      await button("Refresh").click();
      await page.getByText("No matching events.",{exact:false}).waitFor();
      await page.getByLabel("Room number",{exact:true}).fill("999");
      await button("Diagnose").click();
      await page.getByText(/Couldn’t read this room/).waitFor();
      // Exercise the real Fleet tab handoff with a synthetic, hotel-scoped relay.
      const fleetOrigin=new URL(process.env.CARE_FLEET);
      assert.equal(fleetOrigin.hostname,"127.0.0.1");
      const remote=await browser.newPage();
      const staff={id:"demo",username:"tester",displayName:"Tester",role:"IT_TECHNICIAN",permissions:["devices.view","network.manage","system.view"]};
      const calls=[];
      remote.on("pageerror",error=>errors.push(error.message));
      await remote.route("**/*",async route=>{
        const req=route.request(), u=new URL(req.url());
        if(u.origin!==fleetOrigin.origin)return route.abort();
        if(!u.pathname.startsWith("/casting-api/"))return route.continue();
        const path=u.pathname.slice("/casting-api".length);
        if(path==="/api/auth/refresh")return route.fulfill({json:{user:staff,token}});
        if(path==="/api/fleet/hotels/example/console" && req.method()==="POST")return route.fulfill({json:{session:"synthetic",hotel:"Example hotel"}});
        if(path==="/api/fleet/remote/synthetic/api/auth/me")return route.fulfill({json:staff});
        if(path==="/api/fleet/remote/synthetic/api/ops/guest-care"){
          calls.push(u.searchParams.get("room"));
          const result=await app.inject({url:"/api/ops/guest-care"+u.search,headers:{authorization:req.headers().authorization}});
          return route.fulfill({status:result.statusCode,json:result.json()});
        }
        return route.fulfill({status:404,json:{}});
      });
      await remote.goto(new URL("/fleet/open?hotel=example&room=201",fleetOrigin).href);
      await remote.getByText("Recovered",{exact:true}).waitFor({timeout:9000});
      assert.equal(new URL(remote.url()).pathname,"/rooms/troubleshoot");
      assert.deepEqual(calls,["201"]);
      console.log("Fleet handoff passed with a simulated relay and the current controller API");
      assert.deepEqual(errors,[]);
      console.log("Guest centre passed: queue, diagnoses, verified retry, timeline, links, 3 viewport sizes, room switch, checkout and missing room");
    }catch(error){
      console.log(errors.slice(0,3),(await page.locator("body").innerText()).slice(-600));
      throw error;
    }
  }finally{await browser.close();await app.close();await db.$disconnect();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
