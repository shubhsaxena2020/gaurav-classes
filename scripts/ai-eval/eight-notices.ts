// A local PGlite file exercises persistence across separate processes. No app database URL.
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { DB } from "@/db";
import { boards,refreshBoard,storedPages } from "@/server/ai/agent/web-notices";
const root="../gc-logs/web-round8/";
async function main(){
 const client=new PGlite(resolve(root+"notices-db"));
 const db=drizzle(client) as unknown as DB;
 try{
  for (const arg of process.argv.slice(2,4)){
    const board=boards[Number(arg)];
    const {pages,failed}=await refreshBoard(db,board,()=>{});
    const saved=await storedPages(db,board,()=>{}).catch(()=>[]);
    console.log(board.name,pages.length,saved.length);
    writeFileSync(root+"warm-"+arg+".json",JSON.stringify({pages,failed,saved:saved.map(p=>({...p,body:p.body.slice(0,470)}))},null,2));
  }
 }finally{await client.close()}
}
void main();
