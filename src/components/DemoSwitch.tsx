import '../manageDemo.css';

interface DemoSwitchProps {
  id: string;
  /** Says what is switched, and never changes with the state. */
  name: string;
  /** The element with the state in words. */
  describedBy: string;
  isOn: boolean;
  disabled: boolean;
  onSwitch: (on: boolean) => void;
}

/** A switch that moves only when `isOn` does, so once the change is confirmed. */
export function DemoSwitch({ id, name, describedBy, isOn, disabled, onSwitch }: DemoSwitchProps) {
  return (
    // The label makes the room around the switch part of it, for a finger. Its name is the input's own.
    <label className="md-switch">
      <input
        id={id}
        type="checkbox"
        role="switch"
        aria-label={name}
        aria-describedby={describedBy}
        checked={isOn}
        disabled={disabled}
        onChange={() => onSwitch(!isOn)}
      />
    </label>
  );
}
