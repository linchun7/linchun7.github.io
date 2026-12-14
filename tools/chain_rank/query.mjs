import {validateIndex,validateRows,queryRows} from "./model.mjs?v=4";
import {mount} from "../annual_rankings/static-query.mjs?v=22";
import {retailDetailNotes} from "../annual_rankings/retail-detail-notes.mjs?v=1";
mount({validateIndex,validateRows,queryRows,kind:"chain",subjectNote:(name,_edition,active)=>retailDetailNotes({name},active,"chain")[0]??null});
