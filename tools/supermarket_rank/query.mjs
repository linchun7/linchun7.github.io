import {validateIndex,validateRows,queryRows} from "./model.mjs?v=2";
import {mount} from "../annual_rankings/static-query.mjs?v=12";
mount({validateIndex,validateRows,queryRows,kind:"supermarket"});
