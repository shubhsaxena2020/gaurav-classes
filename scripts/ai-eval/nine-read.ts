// Populate only from the application's normal public reader. Marking files are separate.
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { writeFileSync } from "node:fs";
import { boards, refreshBoard, storedPages } from "@/server/ai/agent/web-notices";
import type { DB } from "@/db";
const root="../gc-logs/web-round9/";
async function main(){
  const client=new PGlite();
  try{
    const db=drizzle(client) as unknown as DB;
    for(const name of process.argv.slice(2,5)){
      const b=boards.find(b=>b.name===name)!;
      const log=await refreshBoard(db,b,()=>{});
      const saved=await storedPages(db,b,()=>{}).catch(()=>[]);
      writeFileSync(root+"refresh-"+name+".json",JSON.stringify(log,null,2));
      writeFileSync(root+"pages-"+name+".json",JSON.stringify(saved.map(p=>({...p,storable:true}))));
      console.log(name,saved.length);
    }
  }finally{await client.close()}
}
void main();
