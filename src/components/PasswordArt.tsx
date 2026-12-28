/** Garlic, chili and the like, one path each on a grid of 24. */
const FOOD = [
  'M4 20l6-6M10 14c-3-5 3-11 8-10 1 5-5 11-8 10ZM10 14c1-4 4-7 8-10M10 14c4-1 7-4 8-10',
  'M12 21c-5 0-7-4-6-8 1-3 4-4 4-9 4 2 5 5 5 7 1 0 1-1 1-2 5 5 3 12-4 12ZM12 21c-3-2-2-5 0-7 2 2 3 5 0 7',
  'M4 4c6 1 11 7 12 11l-3 2C9 14 5 9 4 4ZM15 16l5 5',
  'M4 21l9-10M13 11c-1-4 3-8 6-7s1 7-3 8c-1 0-2 0-3-1Z',
  'M5 20C3 10 10 4 20 4c0 11-6 17-14 14M5 20C8 14 12 10 16 8',
  'M12 3c0 4-7 6-7 12 0 4 3 6 7 6s7-2 7-6c0-6-7-8-7-12ZM12 8c-3 4-3 9 0 13M12 8c3 4 3 9 0 13',
];
/** As many as fit on a phone. It says nothing about how long the password is. */
const PLACES = Array.from({ length: 11 }, (_, place) => place);

/** What stands in place of a hidden password. */
export function FoodRow() {
  return PLACES.map((place) => (
    <svg key={place} viewBox="0 0 24 24" aria-hidden="true">
      <path d={FOOD[place % FOOD.length]} />
    </svg>
  ));
}

/**
 * The chef, who looks at the password while it is shown and shuts their eyes while it is hidden. Both pairs
 * of eyes are always drawn and the same face stays in the page, so that signIn.css can move from one to the
 * other: a face that is drawn anew has nothing to move from.
 */
export function ChefFace({ looking }: { looking: boolean }) {
  return (
    <svg className={looking ? 'chef-face is-looking' : 'chef-face'} viewBox="6 0 56 62" aria-hidden="true">
      <path className="chef-hat" d="M18 24v-5C9 19 7 9 16 7c3-6 13-7 18-3 5-4 15-3 18 3 9 2 7 12-2 12v5Z" />
      <path d="M17 28v12c0 13 7 20 17 20s17-7 17-20V28" />
      <g className="chef-open">
        <g className="chef-gaze">
          <ellipse className="chef-eye" cx="27" cy="35" rx="2.3" ry="3.2" />
          <ellipse className="chef-eye" cx="41" cy="35" rx="2.3" ry="3.2" />
        </g>
        <path className="chef-brows" d="M22.5 29.5q4-3 8 0M37.5 29.5q4-3 8 0" />
      </g>
      <path className="chef-shut" d="M22 34q4.5 4 9 0M37 34q4.5 4 9 0" />
      <path className="chef-moustache" d="M34 45C28 42 23 52 10 46M34 45c6-3 11 7 24 1" />
      <path d="M30 53q4 3 8 0" />
    </svg>
  );
}
