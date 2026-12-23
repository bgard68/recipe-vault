import { useCallback, useState } from 'react';
import type { AskAboutRepeats, FoundRepeats, RepeatsChoice } from '../utils/importRepeats';

interface RepeatsQuestion extends FoundRepeats {
  answer: (choice: RepeatsChoice) => void;
}

/** What useImportRepeats returns; ImportRepeatsDialog renders the dialog from it. */
export type ImportRepeatsState = ReturnType<typeof useImportRepeats>;

/** The question what to do with recipes that the list already has; `ask` is for useImportExport. */
export function useImportRepeats() {
  const [question, setQuestion] = useState<RepeatsQuestion | null>(null);

  const ask = useCallback<AskAboutRepeats>(
    (found, signal) =>
      new Promise((resolve) => {
        const answer = (choice: RepeatsChoice) => {
          signal.removeEventListener('abort', cancel);
          setQuestion(null);
          resolve(choice);
        };
        // The session ended or the page is closing: the question goes, and nothing is imported.
        const cancel = () => answer('cancel');
        if (signal.aborted) {
          resolve('cancel');
          return;
        }
        signal.addEventListener('abort', cancel);
        setQuestion({ ...found, answer });
      }),
    []
  );

  return { question, ask };
}
