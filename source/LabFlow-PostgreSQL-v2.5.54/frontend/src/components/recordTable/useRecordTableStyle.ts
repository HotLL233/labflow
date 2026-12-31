import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getSetting,
  updateSetting,
  getUserTableStyle,
  saveUserTableStyle,
  deleteUserTableStyle,
  listUserTableStylePresets,
  saveUserTableStylePreset,
  deleteUserTableStylePreset,
  type UserTableStylePreset,
} from '../../api/admin';
import { useUser } from '../../UserContext';
import {
  DEFAULT_RECORD_TABLE_STYLE, clearDeviceLayoutMode, clearPersonalStyle, createStyleResolver, globalStyleSettingKey,
  loadDeviceLayoutMode, loadPersonalStyle, normalizeActionColors, normalizeRecordTableStyle, normalizeTableLevel,
  personalLayoutKey, personalStyleKey, saveDeviceLayoutMode, savePersonalStyle, stripDeviceOnlyFields,
  tableSxFromSpec, resolveRecordTableStyle,
  type ActionColorKey, type ActionColorPatch, type ActionColorState,
  type CardLevelStyle, type CellStyle, type CellSx, type ConditionalRule, type LayoutMode,
  type RecordTableStyleSpec, type StyleResolver, type TableLevelStyle,
} from '../../utils/recordTableStyle';

/**
 * v2.3.25 记录表样式控制器。
 *
 * 生效优先级：个人视图（本机） → 全局样式（system_settings） → 系统默认。
 * 说明：全局样式写在 `record_table_style_<module>`，保存接口本身要求
 *      `manage:settings` 权限并写审计日志（见 settings_handler.rs）。
 */

export type StyleTarget =
  | { kind: 'body' }
  | { kind: 'header' }
  | { kind: 'column'; column: string }
  | { kind: 'columnHeader'; column: string }
  | { kind: 'row'; rowKey: string };

export interface RecordTableStyleApi {
  spec: RecordTableStyleSpec;
  /** 当前生效来源 */
  source: 'default' | 'global' | 'personal';
  /** 是否绑定个人账号云端同步（公共账号仅保存本机） */
  cloudSynced: boolean;
  /** v2.3.30：发布全局样式只允许系统管理员 */
  canEditGlobal: boolean;
  saving: boolean;
  message: string;
  messageError: boolean;
  clearMessage: () => void;
  /** 修改样式。首次修改会自动生成个人视图副本，不影响其他人。 */
  updateCellStyle: (target: StyleTarget, patch: CellStyle) => void;
  updateTableStyle: (patch: Partial<TableLevelStyle>) => void;
  updateActionColor: (key: ActionColorKey, state: ActionColorState, patch: ActionColorPatch) => void;
  /** 操作列展示模式，供记录列表同步按钮布局与列宽。 */
  actionDisplay: TableLevelStyle['actionDisplay'];
  /** v2.3.32：窄屏卡片外框 / 内框颜色与底色 */
  updateCardStyle: (patch: Partial<CardLevelStyle>) => void;
  /** v2.3.32：每页条数；0 表示沿用页面原有默认 */
  setPageSize: (size: number) => void;
  /** v2.3.34：卡片 / 表格布局方式（auto 按设备判定） */
  setLayoutMode: (mode: LayoutMode) => void;
  setRules: (rules: ConditionalRule[]) => void;
  /** 设置某列宽度（px）；传 undefined 表示恢复自动列宽 */
  setColumnWidth: (column: string, width?: number) => void;
  /** 切换列的显示 / 隐藏 */
  toggleColumnHidden: (column: string) => void;
  /** 全部列恢复显示 */
  showAllColumns: () => void;
  /** 放弃个人视图，重新跟随全局 */
  resetPersonal: () => void;
  /** 个人视图整体恢复系统默认 */
  resetAll: () => void;
  /** 把当前样式发布为全局（仅管理员） */
  saveGlobal: (name?: string) => void;
  /** 个人已保存视图预设（最多 3 套） */
  presets: UserTableStylePreset[];
  maxPresets: number;
  presetsBusy: boolean;
  savePersonalPreset: (name: string, overwriteId?: number) => Promise<boolean>;
  applyPersonalPreset: (presetId: number) => void;
  deletePersonalPreset: (presetId: number) => Promise<void>;
  resolver: StyleResolver;
  tableSx: CellSx;
}

export interface RecordTableStyleOptions {
  /** 页面默认表头底色：吸顶表头需要不透明背景，未显式配置表头填充时使用它 */
  defaultHeaderBg?: string;
}

const emptyRowValues: Record<string, Record<string, string>> = {};
const MAX_LOCAL_PRESETS = 3;

function loadLocalPresets(key: string): UserTableStylePreset[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, MAX_LOCAL_PRESETS) : [];
  } catch {
    return [];
  }
}

function saveLocalPresets(key: string, items: UserTableStylePreset[]) {
  try {
    localStorage.setItem(key, JSON.stringify(items.slice(0, MAX_LOCAL_PRESETS)));
  } catch {
    // 忽略本机存储限制
  }
}

export function useRecordTableStyle(
  moduleKey: string,
  rowValuesByKey: Record<string, Record<string, string>> = emptyRowValues,
  options: RecordTableStyleOptions = {},
): RecordTableStyleApi {
  const { user } = useUser();
  const canEditGlobal = Boolean(user?.is_admin);
  const canCloudSync = Boolean(user?.id) && !user?.is_public_account;
  const defaultHeaderBg = options.defaultHeaderBg;
  const settingKey = globalStyleSettingKey(moduleKey);
  const storageKey = useMemo(() => personalStyleKey(moduleKey, user?.id), [moduleKey, user?.id]);
  const layoutStorageKey = useMemo(() => personalLayoutKey(moduleKey, user?.id), [moduleKey, user?.id]);

  const [globalSpec, setGlobalSpec] = useState<RecordTableStyleSpec>(DEFAULT_RECORD_TABLE_STYLE);
  const [personalSpec, setPersonalSpec] = useState<RecordTableStyleSpec | null>(null);
  const [deviceLayoutMode, setDeviceLayoutMode] = useState<LayoutMode | null>(null);
  const [presets, setPresets] = useState<UserTableStylePreset[]>([]);
  const [presetsBusy, setPresetsBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [messageError, setMessageError] = useState(false);
  const storageKeyRef = useRef(storageKey);
  const layoutStorageKeyRef = useRef(layoutStorageKey);
  const presetsStorageKeyRef = useRef(`${storageKey}_presets`);
  const cloudSyncTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const canCloudSyncRef = useRef(canCloudSync);
  canCloudSyncRef.current = canCloudSync;

  // 本机视图随时可能因为切换账号而变化，这里同步读取一次；个人账号再从服务端拉取云端偏好与已保存视图。
  useEffect(() => {
    storageKeyRef.current = storageKey;
    layoutStorageKeyRef.current = layoutStorageKey;
    presetsStorageKeyRef.current = `${storageKey}_presets`;
    setPersonalSpec(loadPersonalStyle(storageKey));
    setDeviceLayoutMode(loadDeviceLayoutMode(layoutStorageKey));
    if (!canCloudSync) {
      setPresets(loadLocalPresets(`${storageKey}_presets`));
      return;
    }
    let cancelled = false;
    getUserTableStyle(moduleKey)
      .then(response => {
        if (cancelled) return;
        if (response.code === 0 && response.data?.value) {
          const normalized = normalizeRecordTableStyle(response.data.value);
          setPersonalSpec(normalized);
          savePersonalStyle(storageKey, normalized);
        }
      })
      .catch(() => {
        // 云端拉取失败时保留本机缓存，不阻塞页面。
      });
    listUserTableStylePresets(moduleKey)
      .then(response => {
        if (cancelled) return;
        if (response.code === 0 && Array.isArray(response.data)) {
          setPresets(response.data);
        }
      })
      .catch(() => {
        // 拉取失败时保持空列表，不影响主页面。
      });
    return () => {
      cancelled = true;
      if (cloudSyncTimerRef.current) clearTimeout(cloudSyncTimerRef.current);
    };
  }, [storageKey, layoutStorageKey, canCloudSync, moduleKey]);

  const scheduleCloudSave = useCallback((next: RecordTableStyleSpec) => {
    if (!canCloudSyncRef.current) return;
    if (cloudSyncTimerRef.current) clearTimeout(cloudSyncTimerRef.current);
    const payload = stripDeviceOnlyFields(next);
    cloudSyncTimerRef.current = setTimeout(() => {
      saveUserTableStyle(moduleKey, payload).catch(() => {
        setMessage('已保存到本机，云端同步暂失败（稍后修改会自动重试）');
        setMessageError(true);
      });
    }, 500);
  }, [moduleKey]);

  useEffect(() => {
    let cancelled = false;
    let requestId = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
    const current = ++requestId;
    getSetting(settingKey)
      .then(response => {
        if (cancelled || current !== requestId) return;
        // 没有全局配置时回落到默认对象（同一个引用），React 会跳过这次重渲染。
        setGlobalSpec(response.code === 0 && response.data
          ? normalizeRecordTableStyle(response.data.value)
          : DEFAULT_RECORD_TABLE_STYLE);
      })
      .catch(() => {
        // 尚未配置过全局样式时接口返回 404，按系统默认处理即可。
        if (!cancelled && current === requestId) setGlobalSpec(DEFAULT_RECORD_TABLE_STYLE);
      });
    };
    let lastFocusAt = 0;
    const refresh = (event?: Event) => {
      if (event?.type === 'visibilitychange' && document.visibilityState !== 'visible') return;
      if (event?.type === 'labflow-setting-updated' && (event as CustomEvent<string>).detail !== settingKey) return;
      if (event?.type === 'focus' || event?.type === 'visibilitychange') {
        const now = Date.now();
        if (now - lastFocusAt < 1000) return;
        lastFocusAt = now;
      }
      clearTimeout(timer);
      timer = setTimeout(load, 0);
    };
    load();
    window.addEventListener('focus', refresh);
    window.addEventListener('labflow-setting-updated', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('labflow-setting-updated', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [settingKey, user?.id]);

  const baseSpec = useMemo(() => resolveRecordTableStyle(globalSpec, personalSpec, canEditGlobal), [globalSpec, personalSpec, canEditGlobal]);
  const spec = useMemo(() => (
    deviceLayoutMode ? { ...baseSpec, layout: { mode: deviceLayoutMode } } : baseSpec
  ), [baseSpec, deviceLayoutMode]);
  /**
   * v2.3.33：来源直接由规格推断，不再用「是否加载完成」的额外状态。
   * 否则每次进入记录页都会因为一次无意义的状态更新而把整页（含所有记录行）重渲染一遍。
   */
  const source: RecordTableStyleApi['source'] = personalSpec
    ? 'personal'
    : (globalSpec === DEFAULT_RECORD_TABLE_STYLE ? 'default' : 'global');

  /** 所有修改都落在个人视图上（个人账号同步云端）；管理员要发布到全局需要显式点「发布为全局」。 */
  const commit = useCallback((mutate: (current: RecordTableStyleSpec) => RecordTableStyleSpec) => {
    setPersonalSpec(previous => {
      const base = previous ?? globalSpec;
      const next = mutate(base);
      savePersonalStyle(storageKeyRef.current, next);
      if (canCloudSyncRef.current) {
        scheduleCloudSave(next);
        setMessage('已保存到我的视图（将自动同步至个人账号云端）');
      } else {
        setMessage('已保存到本机个人视图；如需所有用户生效，请点击“发布为全局”');
      }
      setMessageError(false);
      return next;
    });
  }, [globalSpec, scheduleCloudSave]);

  const updateCellStyle = useCallback((target: StyleTarget, patch: CellStyle) => {
    commit(current => {
      // 值为 undefined 表示「取消这一项设置」，解析时会自动忽略，等价于回到上层样式。
      const mergeInto = (style: CellStyle): CellStyle => ({ ...style, ...patch });
      switch (target.kind) {
        case 'body':
          return { ...current, body: mergeInto(current.body) };
        case 'header':
          return { ...current, header: mergeInto(current.header) };
        case 'column':
          return { ...current, columns: { ...current.columns, [target.column]: mergeInto(current.columns[target.column] || {}) } };
        case 'columnHeader':
          return { ...current, headerColumns: { ...current.headerColumns, [target.column]: mergeInto(current.headerColumns[target.column] || {}) } };
        case 'row':
          return { ...current, rows: { ...current.rows, [target.rowKey]: mergeInto(current.rows[target.rowKey] || {}) } };
        default:
          return current;
      }
    });
  }, [commit]);

  const updateTableStyle = useCallback((patch: Partial<TableLevelStyle>) => {
    commit(current => ({ ...current, table: normalizeTableLevel({ ...current.table, ...patch }) }));
  }, [commit]);

  const updateActionColor = useCallback((key: ActionColorKey, state: ActionColorState, patch: ActionColorPatch) => {
    if (!canEditGlobal) return;
    commit(current => ({ ...current, actionColors: normalizeActionColors({
      ...current.actionColors,
      [key]: { ...current.actionColors[key], [state]: { ...current.actionColors[key]?.[state], ...patch } },
    }) }));
  }, [canEditGlobal, commit]);

  const updateCardStyle = useCallback((patch: Partial<CardLevelStyle>) => {
    commit(current => ({ ...current, card: { ...current.card, ...patch } }));
  }, [commit]);

  const setPageSize = useCallback((size: number) => {
    commit(current => ({ ...current, paging: { size: size > 0 ? Math.round(size) : 0 } }));
  }, [commit]);

  const setLayoutMode = useCallback((mode: LayoutMode) => {
    setDeviceLayoutMode(mode);
    saveDeviceLayoutMode(layoutStorageKeyRef.current, mode);
    setMessage(`当前设备已切换为${mode === 'auto' ? '自动布局' : mode === 'card' ? '卡片视图' : '表格视图'}（仅影响本设备）`);
    setMessageError(false);
  }, []);

  const setRules = useCallback((rules: ConditionalRule[]) => {
    commit(current => ({ ...current, rules }));
  }, [commit]);

  /** v2.3.30：列宽直接写进样式规格，拖拽表头分隔线与工具栏输入框共用同一份数据。 */
  const setColumnWidth = useCallback((column: string, width?: number) => {
    commit(current => {
      const nextStyle: CellStyle = { ...(current.columns[column] || {}) };
      if (width && width > 0) nextStyle.width = Math.round(width);
      else delete nextStyle.width;
      return { ...current, columns: { ...current.columns, [column]: nextStyle } };
    });
  }, [commit]);

  const toggleColumnHidden = useCallback((column: string) => {
    commit(current => ({
      ...current,
      hiddenColumns: current.hiddenColumns.includes(column)
        ? current.hiddenColumns.filter(item => item !== column)
        : [...current.hiddenColumns, column],
    }));
  }, [commit]);

  const showAllColumns = useCallback(() => {
    commit(current => ({ ...current, hiddenColumns: [] }));
  }, [commit]);

  const resetPersonal = useCallback(() => {
    if (cloudSyncTimerRef.current) clearTimeout(cloudSyncTimerRef.current);
    clearPersonalStyle(storageKeyRef.current);
    clearDeviceLayoutMode(layoutStorageKeyRef.current);
    setPersonalSpec(null);
    setDeviceLayoutMode(null);
    if (canCloudSyncRef.current) {
      deleteUserTableStyle(moduleKey).catch(() => {});
    }
    setMessage('已恢复为跟随全局样式');
    setMessageError(false);
  }, [moduleKey]);

  const resetAll = useCallback(() => {
    if (cloudSyncTimerRef.current) clearTimeout(cloudSyncTimerRef.current);
    clearPersonalStyle(storageKeyRef.current);
    clearDeviceLayoutMode(layoutStorageKeyRef.current);
    setDeviceLayoutMode(null);
    setPersonalSpec(DEFAULT_RECORD_TABLE_STYLE);
    savePersonalStyle(storageKeyRef.current, DEFAULT_RECORD_TABLE_STYLE);
    if (canCloudSyncRef.current) scheduleCloudSave(DEFAULT_RECORD_TABLE_STYLE);
    setMessage('已恢复出厂默认样式');
    setMessageError(false);
  }, [scheduleCloudSave]);

  const saveGlobal = useCallback((name?: string) => {
    setSaving(true);
    const payload: RecordTableStyleSpec & { name?: string } = { ...stripDeviceOnlyFields(spec) };
    if (name) payload.name = name;
    updateSetting(settingKey, payload)
      .then(response => {
        if (response.code !== 0) throw new Error(response.message || '保存失败');
        setGlobalSpec(payload);
        // 发布后本机视图与全局一致，直接放弃个人覆盖，避免"发布完却还显示旧的个人样式"。
        if (cloudSyncTimerRef.current) clearTimeout(cloudSyncTimerRef.current);
        clearPersonalStyle(storageKeyRef.current);
        setPersonalSpec(null);
        if (canCloudSyncRef.current) {
          deleteUserTableStyle(moduleKey).catch(() => {});
        }
        setMessage('全局样式已发布，已切换为跟随全局');
        setMessageError(false);
      })
      .catch((error: unknown) => {
        const detail = error instanceof Error ? error.message : String(error);
        setMessage(`全局样式保存失败：${detail}`);
        setMessageError(true);
      })
      .finally(() => setSaving(false));
  }, [settingKey, spec, moduleKey]);

  const savePersonalPreset = useCallback(async (rawName: string, overwriteId?: number): Promise<boolean> => {
    const name = rawName.trim();
    if (!name) {
      setMessage('请先填写视图名称');
      setMessageError(true);
      return false;
    }
    if (name.length > 30) {
      setMessage('视图名称不能超过 30 个字');
      setMessageError(true);
      return false;
    }
    const payload = stripDeviceOnlyFields(spec);
    if (!canCloudSyncRef.current) {
      setPresets(prev => {
        let next: UserTableStylePreset[];
        const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
        if (overwriteId !== undefined) {
          next = prev.map(item => item.id === overwriteId ? { ...item, name, value: payload as unknown as Record<string, unknown>, updated_at: now } : item);
        } else {
          if (prev.length >= MAX_LOCAL_PRESETS) {
            setMessage(`最多保存 ${MAX_LOCAL_PRESETS} 套个人视图样式，请选择覆盖已有视图或删除后再保存`);
            setMessageError(true);
            return prev;
          }
          next = [{ id: Date.now(), module_key: moduleKey, name, value: payload as unknown as Record<string, unknown>, updated_at: now }, ...prev];
        }
        saveLocalPresets(presetsStorageKeyRef.current, next);
        setPersonalSpec(spec);
        savePersonalStyle(storageKeyRef.current, spec);
        setMessage(`已将「${name}」保存到本机个人视图`);
        setMessageError(false);
        return next;
      });
      return true;
    }
    setPresetsBusy(true);
    try {
      const response = await saveUserTableStylePreset(moduleKey, { id: overwriteId, name, value: payload });
      if (response.code !== 0 || !response.data) {
        throw new Error(response.message || '保存个人视图失败');
      }
      const saved = response.data;
      setPresets(prev => [saved, ...prev.filter(item => item.id !== saved.id)]);
      setPersonalSpec(normalizeRecordTableStyle(payload));
      savePersonalStyle(storageKeyRef.current, normalizeRecordTableStyle(payload));
      setMessage(`已保存为本人视图「${saved.name}」（云端同步）`);
      setMessageError(false);
      return true;
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      setMessage(detail || '保存个人视图失败');
      setMessageError(true);
      return false;
    } finally {
      setPresetsBusy(false);
    }
  }, [moduleKey, spec]);

  const applyPersonalPreset = useCallback((presetId: number) => {
    const target = presets.find(item => item.id === presetId);
    if (!target) return;
    const normalized = normalizeRecordTableStyle(target.value);
    setPersonalSpec(normalized);
    savePersonalStyle(storageKeyRef.current, normalized);
    if (canCloudSyncRef.current) {
      if (cloudSyncTimerRef.current) clearTimeout(cloudSyncTimerRef.current);
      saveUserTableStyle(moduleKey, stripDeviceOnlyFields(normalized)).catch(() => {
        setMessage('已恢复视图到本机，云端同步暂失败');
        setMessageError(true);
      });
    }
    setMessage(`已恢复视图「${target.name}」`);
    setMessageError(false);
  }, [presets, moduleKey]);

  const deletePersonalPreset = useCallback(async (presetId: number) => {
    if (!canCloudSyncRef.current) {
      setPresets(prev => {
        const next = prev.filter(item => item.id !== presetId);
        saveLocalPresets(presetsStorageKeyRef.current, next);
        return next;
      });
      setMessage('已删除本机视图');
      setMessageError(false);
      return;
    }
    setPresetsBusy(true);
    try {
      const response = await deleteUserTableStylePreset(moduleKey, presetId);
      if (response.code !== 0) throw new Error(response.message || '删除视图失败');
      setPresets(prev => prev.filter(item => item.id !== presetId));
      setMessage('已删除已保存的视图');
      setMessageError(false);
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      setMessage(detail || '删除视图失败');
      setMessageError(true);
    } finally {
      setPresetsBusy(false);
    }
  }, [moduleKey]);

  const resolver = useMemo(() => createStyleResolver(spec, rowValuesByKey), [spec, rowValuesByKey]);
  const tableSx = useMemo(() => tableSxFromSpec(spec, defaultHeaderBg), [spec, defaultHeaderBg]);

  return {
    spec,
    source,
    cloudSynced: canCloudSync,
    canEditGlobal,
    saving,
    message,
    messageError,
    clearMessage: () => setMessage(''),
    updateCellStyle,
    updateTableStyle,
    updateActionColor,
    actionDisplay: spec.table.actionDisplay,
    updateCardStyle,
    setPageSize,
    setLayoutMode,
    setRules,
    setColumnWidth,
    toggleColumnHidden,
    showAllColumns,
    resetPersonal,
    resetAll,
    saveGlobal,
    presets,
    maxPresets: MAX_LOCAL_PRESETS,
    presetsBusy,
    savePersonalPreset,
    applyPersonalPreset,
    deletePersonalPreset,
    resolver,
    tableSx,
  };
}
