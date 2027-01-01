import type { ManageDemo } from '../hooks/useManageDemo';
import { IncludeDialog } from './IncludeDialog';

/** The question about a recipe's notes and photo, over the page "Manage demo" or over the recipe's window. */
export function DemoQuestion({ question }: { question: ManageDemo['demo']['question'] }) {
  if (!question.recipe) return null;
  return (
    <IncludeDialog
      recipe={question.recipe}
      purpose={question.purpose}
      publication={question.publication}
      standsFor={question.standsFor}
      latest={question.latest}
      busy={question.busy}
      waits={question.waits}
      problem={question.problem}
      onAnswer={(ticked) => void question.answer(ticked)}
      onClose={question.close}
      onTryAgain={question.tryAgain}
    />
  );
}
