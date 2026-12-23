import { tagsFrom } from './buildRecipeInput';
import { holidayOf, type Holiday } from './holidays';

/** Whether the text of the form's tag field has this holiday in it, however it is spelled. */
export function hasHoliday(tagsInput: string, holiday: Holiday): boolean {
  return tagsFrom(tagsInput).some((tag) => holidayOf(tag) === holiday);
}

/**
 * Adds the holiday after the last tag. A comma or spaces left at the end stay at the end, so
 * taking the holiday out again gives back the text as it was.
 */
function withHoliday(tagsInput: string, { tag }: Holiday): string {
  // Up to the comma after the last tag, or to the end.
  const tags = /^.*[^\s,][^,]*/s.exec(tagsInput)?.[0];
  if (tags === undefined) return tag + tagsInput.trimStart();
  return `${tags}, ${tag}${tagsInput.slice(tags.length)}`;
}

/** Takes the holiday out, in every spelling it is there in. */
function withoutHoliday(tagsInput: string, holiday: Holiday): string {
  const parts = tagsInput.split(',');
  const kept = parts.filter((part) => holidayOf(part) !== holiday).join(',');
  // Without the first tag, the space after its comma would be left at the start.
  return holidayOf(parts[0]) === holiday ? kept.trimStart() : kept;
}

/** Adds the holiday to the text of the tag field, or takes it out if it is there. The rest stays as typed. */
export function toggleHoliday(tagsInput: string, holiday: Holiday): string {
  return hasHoliday(tagsInput, holiday) ? withoutHoliday(tagsInput, holiday) : withHoliday(tagsInput, holiday);
}
