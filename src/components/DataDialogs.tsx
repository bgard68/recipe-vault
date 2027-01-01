import type { DeleteAllDataState } from '../hooks/useDeleteAllData';
import type { useImportExport } from '../hooks/useImportExport';
import type { ImportRepeatsState } from '../hooks/useImportRepeats';
import type { RestoreSamplesState } from '../hooks/useRestoreSamples';
import { BackupPhotosDialog } from './BackupPhotosDialog';
import { DeleteAllDataDialog } from './DeleteAllDataDialog';
import { ImportRepeatsDialog } from './ImportRepeatsDialog';
import { RestoreSamplesDialog } from './RestoreSamplesModal';

interface DataDialogsProps {
  data: {
    importRepeats: ImportRepeatsState;
    importExport: Pick<ReturnType<typeof useImportExport>, 'photoBackup'>;
    restore: RestoreSamplesState;
    deleteAll: DeleteAllDataState;
  };
  isDemo: boolean;
}

/**
 * The windows for the user's data as a whole: import and export, the sample recipes, and delete.
 * Each shows itself only when it is open; a later one is on top.
 */
export function DataDialogs({ data, isDemo }: DataDialogsProps) {
  return (
    <>
      <ImportRepeatsDialog repeats={data.importRepeats} />
      <BackupPhotosDialog backup={data.importExport.photoBackup} />
      <RestoreSamplesDialog restore={data.restore} isDemo={isDemo} />
      <DeleteAllDataDialog state={data.deleteAll} isDemo={isDemo} />
    </>
  );
}
