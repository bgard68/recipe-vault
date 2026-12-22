// What the screen says, for the tests of the meal plan, the shopping list and shared recipes.

/**
 * Names the specification does not fix word for word, in one place. If one is not what the screen
 * says, change it here; the checks that use it must stay as they are.
 */
export const WORDS = {
  planDialog: /plan/i,
  dayField: /^(day|date)\b/i,
  servingsField: /servings/i,
  savePlan: /^(plan|add|save)\b/i,
  changeEntry: /^(edit|change|move)\b/i,
  removeEntry: /^(remove|delete)\b/i,
  addWeekToList: /add.*shopping list/i,
  confirmAddWeek: /^add\b/i,
  clearTicked: /(clear|remove|delete).*(ticked|checked|done|bought)/i,
  shareDialog: /share/i,
  createLink: /^(create|make|get|turn on|share)\b/i,
  newLink: /new link/i,
  replaceLink: /^replace/i,
  turnOff: /turn off|stop sharing/i,
  showPhoto: /show photo/i,
};

// Fixed by the specification.
export const DEAD_LINK = 'This link does not work. It may have been turned off.';
