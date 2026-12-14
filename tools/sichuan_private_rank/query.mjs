import {validateIndex,validateRows,queryRows} from "./model.mjs?v=12";
import {mount} from "../annual_rankings/static-query.mjs?v=22";
import {sichuanSubjectNote} from '../annual_rankings/sichuan-subject-notes.mjs?v=1';
if(mount({validateIndex,validateRows,queryRows,kind:"sichuan",shareUrl:true,subjectNote:(name,edition)=>sichuanSubjectNote(name,edition,'private')}))document.dispatchEvent(new Event("sichuan-private-ranking-ready"));
