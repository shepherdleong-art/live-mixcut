'use client';

import { useEffect, useSyncExternalStore } from 'react';
import {
  FormulaMaterialFolderSaveConflict,
  FormulaMaterialFolderSaveManager,
  getFormulaMaterialFolderSaveManager,
  type FormulaMaterialFolderSavePort,
  type FormulaMaterialFolderSaveSnapshot,
} from './material-folder-save';

export function useFormulaMaterialFolderSave(
  projectId: string,
  batchId: string,
  port: FormulaMaterialFolderSavePort,
): { manager: FormulaMaterialFolderSaveManager; snapshot: FormulaMaterialFolderSaveSnapshot } {
  const manager = getFormulaMaterialFolderSaveManager(projectId, batchId);
  useEffect(() => { manager.configure(port); }, [manager, port]);
  const snapshot = useSyncExternalStore(manager.subscribe, manager.getSnapshot, manager.getSnapshot);
  return { manager, snapshot };
}

export { FormulaMaterialFolderSaveConflict };
