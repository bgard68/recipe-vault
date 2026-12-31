import { RECIPE_CATEGORIES, type RecipeCategory } from '../types/recipe';
import { matchingNames, typedLength, withoutTyped } from '../utils/filterChoices';
import type { Holiday } from '../utils/holidays';
import { chosenFirst } from '../utils/tagChoices';

/** What the search box can filter by, what is chosen, and how to change that. */
export interface SearchFilters {
  category: 'All' | RecipeCategory;
  onCategoryChange: (category: 'All' | RecipeCategory) => void;
  favoritesOnly: boolean;
  onToggleFavoritesOnly: () => void;
  quickOnly: boolean;
  onToggleQuickOnly: () => void;
  easyOnly: boolean;
  onToggleEasyOnly: () => void;
  /** The recipes' tags, the most used first. Without any, there is no group for them. */
  tags?: readonly string[];
  chosenTags?: readonly string[];
  onToggleTag: (tag: string) => void;
  /** The chosen holiday, which must be one of `holidays`. */
  holiday?: Holiday;
  /** The holidays to choose from. Without any, there is no group for them. */
  holidays?: readonly Holiday[];
  onHolidayChange: (holiday: Holiday | undefined) => void;
}

/** One filter of the search box. */
export interface FilterChoice {
  name: string;
  /** What else finds it when typed. Enter chooses it only for its name. */
  alias?: string;
  chosen: boolean;
  /** Chooses it, or undoes that. */
  toggle: () => void;
  /** Says what it does, so no part of its name is what was typed. */
  isAction?: boolean;
}

export interface FilterGroup {
  name: string;
  choices: FilterChoice[];
}

/** As many tags as fit in two or three rows. Typing finds the others. */
const TAGS_OFFERED = 8;

/** Every filter there is, chosen or not. One type and one holiday at a time; tags add up. */
export function filterGroups(filters: SearchFilters): FilterGroup[] {
  const { category, onCategoryChange, holiday, holidays = [], onHolidayChange, tags = [], chosenTags = [], onToggleTag } = filters;
  return [
    {
      name: 'Type',
      choices: RECIPE_CATEGORIES.map((name) => {
        const chosen = name === category;
        return { name, chosen, toggle: () => onCategoryChange(chosen ? 'All' : name) };
      }),
    },
    {
      name: 'Show',
      choices: [
        { name: 'Favorites', chosen: filters.favoritesOnly, toggle: filters.onToggleFavoritesOnly },
        { name: '30 min or less', alias: 'quick', chosen: filters.quickOnly, toggle: filters.onToggleQuickOnly },
        { name: 'Easy', chosen: filters.easyOnly, toggle: filters.onToggleEasyOnly },
      ],
    },
    {
      name: 'Tags',
      choices: chosenFirst(chosenTags, tags).map((tag) => ({
        name: `#${tag}`,
        alias: tag,
        chosen: chosenTags.includes(tag),
        toggle: () => onToggleTag(tag),
      })),
    },
    // Last, as there can be many.
    {
      name: 'Holiday',
      choices: holidays.map((h) => {
        const chosen = h === holiday;
        return { name: h.name, chosen, toggle: () => onHolidayChange(chosen ? undefined : h) };
      }),
    },
  ];
}

const typedNames = ({ name, alias }: FilterChoice) => (alias ? [name, alias] : [name]);

/** The groups with the choices that the end of the search could mean, without those left empty. */
export function offeredGroups(search: string, groups: FilterGroup[]): FilterGroup[] {
  const offered = new Set(matchingNames(search, groups.flatMap(({ choices }) => choices.flatMap(typedNames))));
  return groups
    .map((group) => {
      const choices = group.choices.filter((choice) => typedNames(choice).some((name) => offered.has(name)));
      return { ...group, choices: group.name === 'Tags' ? choices.slice(0, TAGS_OFFERED) : choices };
    })
    .filter((group) => group.choices.length > 0);
}

/** The search without the typed start of a choice that was chosen. */
export function withoutChoice(search: string, choice: FilterChoice): string {
  const typed = typedNames(choice).find((name) => withoutTyped(search, name) !== search);
  return typed === undefined ? search : withoutTyped(search, typed);
}

/** A choice's name in two parts: what the search has typed of it, and the rest. */
export function typedParts(search: string, { name, isAction }: FilterChoice): [string, string] {
  if (isAction) return [name, ''];
  // "chi" is the start of "#chicken" too.
  const afterHash = name.startsWith('#') ? typedLength(search, name.slice(1)) : 0;
  const length = afterHash > 0 ? afterHash + 1 : typedLength(search, name);
  return length > 0 ? [name.slice(0, length), name.slice(length)] : [name, ''];
}
