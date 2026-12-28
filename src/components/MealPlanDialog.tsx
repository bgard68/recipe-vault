import type { ReactNode } from 'react';
import '../mealPlan.css';
import { DialogFrame } from './DialogFrame';

interface MealPlanDialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * The meal plan's dialogs: the frame they share with "Add from recipes", in which Escape and a
 * click outside always close, and the meal plan's stylesheet for what is in them.
 */
export function MealPlanDialog({ title, onClose, children }: MealPlanDialogProps) {
  return (
    <DialogFrame title={title} onClose={onClose}>
      {children}
    </DialogFrame>
  );
}
