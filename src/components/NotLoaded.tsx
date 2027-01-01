import { RotateCcw } from 'lucide-react';
import '../manageDemo.css';

interface NotLoadedProps {
  /** Of its button. */
  id: string;
  text: string;
  onRetry: () => void;
}

/** In place of a list that could not be loaded. */
export function NotLoaded({ id, text, onRetry }: NotLoadedProps) {
  return (
    <div className="alert-banner alert-danger md-problem" role="alert">
      <span>{text}</span>
      <button id={id} type="button" className="btn btn-secondary" onClick={onRetry}>
        <RotateCcw size={16} aria-hidden="true" /> Try again
      </button>
    </div>
  );
}
