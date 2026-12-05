import {validateIndex,validateRows,queryRows} from "./model.mjs?v=1";
import {mount} from "../annual_rankings/static-query.mjs?v=10";
mount({validateIndex,validateRows,queryRows,kind:"supermarket"});
