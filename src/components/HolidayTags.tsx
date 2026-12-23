import { Check, Plus } from 'lucide-react';
import { useId } from 'react';
import '../holidayTags.css';
import { HOLIDAYS } from '../utils/holidays';
import { hasHoliday, toggleHoliday } from '../utils/holidayTags';

interface HolidayTagsProps {
  /** The text of the tag field. */
  value: string;
  onChange: (value: string) => void;
}

/**
 * The holidays under the recipe form's tag field: one tap adds the tag to the text, another takes
 * it out. At the tag limit they still add, and the field then says what to remove, as for a tag
 * typed by hand.
 */
export function HolidayTags({ value, onChange }: HolidayTagsProps) {
  const labelId = useId();
  return (
    <div className="holiday-tags" role="group" aria-labelledby={labelId}>
      <span id={labelId}>Holidays</span>
      {HOLIDAYS.map((holiday) => {
        const chosen = hasHoliday(value, holiday);
        // Both icons are the same size, so a tap does not move the other buttons.
        const Icon = chosen ? Check : Plus;
        return (
          <button
            key={holiday.tag}
            type="button"
            className="filter-pill"
            aria-pressed={chosen}
            onClick={() => onChange(toggleHoliday(value, holiday))}
          >
            <Icon size={12} aria-hidden="true" />
            {holiday.name}
          </button>
        );
      })}
    </div>
  );
}
