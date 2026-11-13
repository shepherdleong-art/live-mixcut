import type { FormulaMaterialContent } from './material-notes.ts';
import type { FormulaAvailableRange } from './range-contract.ts';
import type { ViralPlatform } from '../viral/platforms.ts';

/** 次级资料编辑的字段级请求；只提交用户实际改动的字段。 */
export interface FormulaMaterialDetailsInput {
  assetId: string;
  profile?: {
    bindingId: string;
    expectedProfileId: string | null;
    description?: string;
    category?: string;
    sellingPoints?: string[];
    actions?: string[];
    speech?: FormulaMaterialContent['speech'];
  };
  range?: {
    expectedRevision: number;
    inUs: number;
    outUs: number;
  };
  platforms?: {
    expectedRevision: number;
    value: ViralPlatform[];
  };
  voiceOver?: {
    expectedRevision: number;
    value: boolean | null;
  };
  logicalCode?: {
    bindingId: string;
    expected: string | null;
    value: string;
  };
}

export interface FormulaMaterialProfileUndoSnapshot {
  bindingId: string;
  beforeContent: FormulaMaterialContent;
  beforeProfileId: string | null;
  afterProfileId: string;
  afterRevision: number;
}

export interface FormulaMaterialRangeUndoSnapshot {
  contentFingerprint: string;
  mediaDurationUs: number;
  before: {
    ranges: Array<{
      label: string;
      inUs: number;
      outUs: number;
      protected: FormulaAvailableRange['protected'];
    }>;
    revision: number;
    id: string;
  } | null;
  after: {
    revision: number;
    id: string;
  };
}

export interface FormulaMaterialDetailAssignmentSnapshot {
  revision: number;
  platforms: ViralPlatform[] | null;
  voiceOver: boolean | null;
}

export interface FormulaMaterialSavedDetailChange {
  kind: 'material';
  assetId: string;
  profile?: FormulaMaterialProfileUndoSnapshot;
  range?: FormulaMaterialRangeUndoSnapshot;
  details?: {
    before: FormulaMaterialDetailAssignmentSnapshot | null;
    after: FormulaMaterialDetailAssignmentSnapshot;
  };
  logicalCode?: {
    bindingId: string;
    before: string | null;
    after: string;
  };
}

export interface FormulaMaterialDetailsSaveResult {
  revision: number;
  change: FormulaMaterialSavedDetailChange | null;
}
