import { Download, Upload } from 'lucide-react';
import type { ExportBackupState, ExportView } from '../hooks/useExportBackup';
import type { ImportPhotosState, ImportPhotosView } from '../hooks/useImportPhotos';
import { photosText, readyPhotosMessage } from '../utils/photoMessages';
import { FIRST_BUTTON, PhotoTransferModal } from './PhotoTransferModal';

interface BackupPhotosDialogProps {
  /** useImportExport's photoBackup. */
  backup: { exporting: ExportBackupState; adding: ImportPhotosState };
}

/** Shown while an export or import with pictures needs the user. App renders this, and so do the tests. */
export function BackupPhotosDialog({ backup: { exporting, adding } }: BackupPhotosDialogProps) {
  // One at a time: Export can still be pressed while the recipes of an import are being sent. The import
  // goes on behind the export's window, and shows its own afterwards.
  if (exporting.view) return <ExportPhotosDialog view={exporting.view} state={exporting} />;
  return adding.view && <ImportPhotosDialog view={adding.view} state={adding} />;
}

function ExportPhotosDialog({ view, state }: { view: ExportView; state: ExportBackupState }) {
  if (view.step === 'collecting') {
    return (
      <PhotoTransferModal
        icon={Download}
        title="Getting your photos"
        text="Your photos go into the backup too. With many photos this can take a few minutes. Keep this page open."
        progress={view}
        onLeave={state.close}
      >
        <button type="button" className="btn btn-secondary" onClick={state.close} {...FIRST_BUTTON}>
          Cancel
        </button>
      </PhotoTransferModal>
    );
  }
  const missing = view.total - view.photos.size;
  return (
    <PhotoTransferModal
      icon={Download}
      title={missing > 0 ? 'Some photos are missing' : 'Your backup is ready'}
      text={readyPhotosMessage(view.photos.size, view.total, view.stoppedBy)}
      onLeave={state.close}
    >
      {missing > 0 && (
        <button type="button" className="btn btn-primary" onClick={state.retry} {...FIRST_BUTTON}>
          Try again
        </button>
      )}
      {missing > 0 ? (
        <button type="button" className="btn btn-secondary" onClick={state.save}>
          {`Save without ${photosText(missing)}`}
        </button>
      ) : (
        <button type="button" className="btn btn-primary" onClick={state.save} {...FIRST_BUTTON}>
          Save file
        </button>
      )}
      <button type="button" className="btn btn-secondary" onClick={state.close}>
        Cancel
      </button>
    </PhotoTransferModal>
  );
}

function ImportPhotosDialog({ view, state }: { view: ImportPhotosView; state: ImportPhotosState }) {
  if (view.step === 'adding') {
    return (
      <PhotoTransferModal
        icon={Upload}
        title="Adding your photos"
        text="With many photos this can take a few minutes. Keep this page open."
        progress={view}
        onLeave={() => {
          state.stop();
          // What was not added is shown next, in the same window.
          return false;
        }}
      >
        <button type="button" className="btn btn-secondary" onClick={state.stop} {...FIRST_BUTTON}>
          Stop
        </button>
      </PhotoTransferModal>
    );
  }
  return (
    <PhotoTransferModal icon={Upload} title="Some photos were not added" text={view.message} onLeave={state.close}>
      {view.canRetry && (
        <button type="button" className="btn btn-primary" onClick={() => void state.retry()} {...FIRST_BUTTON}>
          Try again
        </button>
      )}
      <button
        type="button"
        className={`btn ${view.canRetry ? 'btn-secondary' : 'btn-primary'}`}
        onClick={state.close}
        {...(view.canRetry ? {} : FIRST_BUTTON)}
      >
        Close
      </button>
    </PhotoTransferModal>
  );
}
