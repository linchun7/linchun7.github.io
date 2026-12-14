import {validateIndex,validateRows,queryRows} from "./model.mjs?v=4";
import {mount} from "../annual_rankings/static-query.mjs?v=21";
mount({validateIndex,validateRows,queryRows,kind:"supermarket"});
