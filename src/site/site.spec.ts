import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test("a name carries into the real request without submitting it",async({page})=>{
  await page.clock.install();
  let delayed=false;
  await page.route(url=>url.pathname==="/register",async route=>{
    if(!delayed){
      delayed=true;
      await page.clock.fastForward(31000);
    }
    await route.continue();
  });
  await page.goto("/");
  await page.getByLabel("Student name").fill("Sample Student");
  await page.getByRole("button",{name:"Request admission"}).click();
  await expect(page).toHaveURL("http://localhost:3311/register",{timeout:32000});
  expect(delayed).toBe(true);
  await expect(page.locator('input[name="name"]')).toHaveValue("Sample Student");
});

test("all stops, exam flip, lessons and batches work by keyboard",async({page})=>{
  const errors:string[]=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("console",m=>{ if(m.text().includes("Shader Error"))errors.push(m.text()) });
  await page.goto("/");
  await expect(page.locator(".world[data-ready]")).toHaveCount(1);
  const rail=page.getByRole("navigation",{name:"Jump to scene"});
  await expect(rail.getByRole("link")).toHaveCount(8);
  await rail.getByRole("link",{name:"Exams"}).click();
  const deck=page.locator(".deck");
  await expect(deck).toBeInViewport({ratio:.85});
  await deck.press("ArrowRight");
  await expect(deck).toHaveAccessibleName(/Bank admit card/);
  await deck.press("Enter");
  await expect(deck).toHaveAttribute("aria-pressed","true");
  await expect(page.locator("#exam-details")).toContainText("Bank recruitment");
  await rail.getByRole("link",{name:"The shortcut"}).click();
  await expect(page.locator("#maths header")).toBeInViewport();
  await page.getByRole("button",{name:"Cancel",exact:true}).click();
  await expect(page.locator("#maths .equation")).toHaveText("(a + b)² + (a − b)² = 2(a² + b²)");
  await rail.getByRole("link",{name:"Timetable"}).click();
  const batches=page.locator("#day button");
  await expect(batches.first()).toBeInViewport();
  await expect(batches).toHaveCount(5);
  for(const button of await batches.all()){
    await expect(button).toContainText("Sample");
    await button.press("Enter");
    await expect(button).toHaveAttribute("aria-pressed","true");
  }
  expect(errors).toEqual([]);
});

test("the round scores all ten keys, explains errors and restarts",async({page})=>{
  await page.goto("/");
  await page.locator(".world[data-ready]").waitFor();
  await page.locator("#round").evaluate(s=>s.scrollIntoView());
  await page.getByText("Start the round").click();
  for(const key of "adacbdacbd")await page.keyboard.press(key);
  await expect(page.locator("#round [role=status]")).toContainText("9 / 10");
  await page.locator("#round summary").click();
  await expect(page.locator("#round li")).toContainText("3/8");
  await expect(page.getByText("Get your plan")).toHaveAttribute("href","/register");
  await page.getByText("Try again").click();
  await expect(page.locator("#round .time")).toContainText("Question 1");
});

for(const mode of ["reduce","off"]) test(mode+" uses the still lesson with interactive controls",async({page})=>{
  await page.setViewportSize({width:390,height:844});
  if(mode==="reduce")await page.emulateMedia({reducedMotion:"reduce"});
  else await page.addInitScript(()=>{
    const original=HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype,"getContext",{value:function(type:string,...args:unknown[]){
      return type==="webgl2"?null:Reflect.apply(original,this,[type,...args]);
    }});
  });
  await page.goto("/");
  await expect(page.locator(".rail a:visible")).toHaveCount(8);
  await page.locator("#exams .options button").nth(4).click();
  await page.locator(".deck").click();
  await expect(page.locator("#exam-details")).toContainText("Uttar Pradesh");
  await page.locator("#maths .steps button").last().click();
  await expect(page.locator("#maths .fraction")).toHaveText("2");
  await page.locator("#day button").last().click();
  await expect(page.locator("#day .hour")).toContainText("7 PM");
  await page.locator("#system button").last().click();
  await expect(page.locator("#system img")).toHaveAttribute("alt",/Timetable/);
  await page.getByLabel("Student name").fill("A Sample");
  await expect(page.locator(".pass b")).toHaveText("A Sample");
  await expect(page.locator(".world[data-ready]")).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
});

test("the public HTML has no serious accessibility violations",async({page})=>{
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.goto("/");
  const audit=await new AxeBuilder({page}).include("main").withTags(["wcag2a","wcag2aa","wcag21a","wcag21aa"]).analyze();
  const problems=audit.violations.filter(v=>v.impact==="serious" || v.impact==="critical");
  expect(problems.map(v=>[v.id,v.nodes.map(n=>[n.target,n.failureSummary])])).toEqual([]);
});

test("all eight jump targets are visible and a finger can drag the ring",async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto("/");
  await page.locator(".world[data-ready]").waitFor();
  const rail=page.locator(".rail a");
  await expect(page.locator(".rail a:visible")).toHaveCount(8);
  await rail.nth(1).click();
  await expect(page.locator("#exams .deck")).toBeInViewport({ratio:.98});
  const cdp=await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true});
  await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x:310,y:412}]});
  for(let i=1;i<=12;i++){
    await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x:310-16*i,y:412}]});
  }
  await page.waitForTimeout(130);
  await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  await expect(page.locator("#exams")).toHaveAttribute("data-index","1");
  await page.mouse.click(180,420);
  await expect(page.locator("#exams")).toHaveAttribute("data-back","true");
  await rail.last().click();
  await expect(page.locator("#candidate")).toBeInViewport({timeout:8000});
  await page.emulateMedia({reducedMotion:"reduce"});
  await expect(page.locator(".world[data-ready]")).toHaveCount(0);
  await page.emulateMedia({reducedMotion:"no-preference"});
  await expect(page.locator(".world[data-ready]")).toHaveCount(1);
});
