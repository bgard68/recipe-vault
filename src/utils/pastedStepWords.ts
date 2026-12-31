// The words that tell a line of cooking instructions from the other lines of a paste.

/** A step's usual first words, to notice one among text that is being left out. */
export const STEP_WORDS =
  /^(?:add|allow|arrange|bake|beat|blend|boil|bring|brush|chill|chop|combine|cook|cool|cover|cut|dice|drain|drizzle|fill|fold|fry|garnish|grease|grill|heat|knead|lay|leave|let|line|lower|melt|mix|place|pour|preheat|press|put|reduce|refrigerate|remove|repeat|rest|return|roast|roll|season|serve|set|simmer|slice|spoon|spread|sprinkle|stir|strain|take|tip|top|toss|transfer|turn|whisk)\b/i;

/** More of them, too common elsewhere to go by except right after a list of ingredients. */
const MORE_STEP_WORDS =
  /^(?:after|as|assemble|before|begin|blitz|carefully|check|coat|continue|crush|dip|dissolve|divide|do|don't|dust|enjoy|finally|finish|first|flip|for|form|freeze|gently|give|if|in|increase|keep|make|marinate|mash|meanwhile|microwave|next|now|on|once|peel|prepare|process|pulse|rinse|saut[e\u00E9]|scoop|scrape|sear|separate|shake|shape|shred|slowly|soak|squeeze|start|steam|store|then|to|toast|use|using|wash|when|while|whip|with|wrap|you|your)(?![\p{L}'\u2019])/iu;

/** True for a line that can begin the steps under a list of ingredients. */
export const startsLikeStep = (line: string) => STEP_WORDS.test(line) || MORE_STEP_WORDS.test(line);

/** Words that cooking instructions use and other writing seldom does. */
export const COOKING_WORDS =
  /\b(?:bake|beat|blend|blitz|boil|chill|chop|combine|cook|drain|drizzle|fry|garnish|grease|knead|marinate|melt|microwave|mix|oven|pan|pot|bowl|preheat|refrigerate|roast|saucepan|saut\u00E9|saute|simmer|skillet|sprinkle|stir|whisk)\b/i;
