import {validateIndex,validateRows,queryRows} from "./model.mjs?v=10";
import {mount} from "../annual_rankings/static-query.mjs?v=18";
if(mount({validateIndex,validateRows,queryRows,kind:"sichuan",shareUrl:true}))document.dispatchEvent(new Event("sichuan-private-ranking-ready"));
