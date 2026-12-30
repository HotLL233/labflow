import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  Alert, Box, Button, Checkbox, Chip, Collapse, Dialog, DialogActions, DialogContent,
  DialogTitle, Divider, FormControlLabel, IconButton, MenuItem, Paper, Portal, Stack,
  Switch, TextField, Tooltip, Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import CloseIcon from '@mui/icons-material/Close';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import DownloadIcon from '@mui/icons-material/Download';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';
import GpsFixedIcon from '@mui/icons-material/GpsFixed';
import HistoryIcon from '@mui/icons-material/History';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import RestoreIcon from '@mui/icons-material/Restore';
import SaveIcon from '@mui/icons-material/Save';
import SettingsIcon from '@mui/icons-material/Settings';
import ShieldOutlinedIcon from '@mui/icons-material/ShieldOutlined';
import StopIcon from '@mui/icons-material/Stop';
import TouchAppIcon from '@mui/icons-material/TouchApp';
import type { TourChapterRevisionDto, TourChapterUpsertPayload } from '../../api/tour';
import {
  createCustomTourChapter,
  getTourChapterRevisions,
  rollbackTourChapter,
  updateTourChapter,
} from '../../api/tour';
import {
  chapterToSnapshotDto,
  normalizePermsList,
  stepToStepDto,
  type MergedTourChapter,
  type TourChapter,
  type TourStep,
} from './types';
import {
  buildCrossScreenSelector,
  decodeTargetFingerprint,
  describeTargetFingerprint,
  getSafeViewport,
  isFingerprintHint,
  resolveTourTarget,
  scrollTargetIntoSafeView,
} from './tourTarget';
import {
  buildExportBundle,
  chapterToExportSnapshot,
  downloadTourJson,
  formatRecordedStepCopy,
  getActionLabel,
  isDangerousSubmitElement,
  isDuplicateRecordedStep,
  isPasswordField,
  sanitizeFilenamePart,
  shouldSkipNoiseClick,
  type ImportedTourChapter,
} from './tourTransfer';

export interface RecorderDraft {
  mode: 'create' | 'edit';
  chapterId?: string;
  isBuiltin: boolean;
  title: string;
  tag: string;
  desc: string;
  requirePerms: string[];
  includeInAutoFlow: boolean;
  isEnabled: boolean;
  sortOrder: number;
  changeNote: string;
  steps: TourStep[];
  factoryChapter?: TourChapter;
}

const AUDIENCE_PRESETS: { label: string; perms: string[] }[] = [
  { label: '全员可见', perms: [] },
  { label: '研发送样', perms: ['entry:sample'] },
  { label: '分析检测', perms: ['entry:workload'] },
  { label: '辅助工作', perms: ['entry:auxiliary', 'records:auxiliary:manage'] },
  { label: '样品信息登记', perms: ['entry:sample-info'] },
  { label: '送样记录', perms: ['entry:sample', 'records:rd:view-lab', 'records:rd:view-all', 'sample:collect'] },
  { label: '统计报表', perms: ['stats:portal:workload', 'stats:portal:rd', 'stats:portal:sample-info'] },
  { label: '人员变动', perms: ['feedback:personnel:view', 'feedback:personnel:edit'] },
  { label: '管理员', perms: ['manage:*'] },
];

export function draftFromChapter(chapter: MergedTourChapter): RecorderDraft {
  return {
    mode: 'edit',
    chapterId: chapter.id,
    isBuiltin: chapter.isBuiltin,
    title: chapter.title,
    tag: chapter.tag,
    desc: chapter.desc,
    requirePerms: normalizePermsList(chapter.requirePerm),
    includeInAutoFlow: chapter.includeInAutoFlow,
    isEnabled: chapter.isEnabled,
    sortOrder: chapter.sortOrder,
    changeNote: '',
    steps: chapter.steps.map(s => ({ ...s })),
    factoryChapter: chapter.factoryChapter,
  };
}

export function createEmptyDraft(): RecorderDraft {
  return {
    mode: 'create',
    isBuiltin: false,
    title: '',
    tag: '自定义录制',
    desc: '',
    requirePerms: [],
    includeInAutoFlow: false,
    isEnabled: true,
    sortOrder: 200,
    changeNote: '',
    steps: [],
  };
}

export function draftFromImported(
  imported: ImportedTourChapter,
  existing?: MergedTourChapter | null,
): RecorderDraft {
  if (existing) {
    return {
      mode: 'edit',
      chapterId: existing.id,
      isBuiltin: existing.isBuiltin,
      title: imported.title,
      tag: imported.tag || existing.tag,
      desc: imported.desc,
      requirePerms: imported.requirePerms,
      includeInAutoFlow: imported.includeInAutoFlow,
      isEnabled: imported.isEnabled,
      sortOrder: imported.sortOrder ?? existing.sortOrder,
      changeNote: '从 JSON 导入更新',
      steps: imported.steps.map(s => ({ ...s })),
      factoryChapter: existing.factoryChapter,
    };
  }
  return {
    mode: 'create',
    isBuiltin: false,
    title: imported.title,
    tag: imported.tag || '导入向导',
    desc: imported.desc,
    requirePerms: imported.requirePerms,
    includeInAutoFlow: imported.includeInAutoFlow,
    isEnabled: imported.isEnabled,
    sortOrder: imported.sortOrder ?? 200,
    changeNote: '从 JSON 导入',
    steps: imported.steps.map(s => ({ ...s })),
  };
}

interface RectBox {
  top: number;
  left: number;
  right: number;
  bottom: number;
}

interface TourRecorderProps {
  draft: RecorderDraft;
  previewing: boolean;
  resolveRoute: (rawRoute: string) => Promise<string>;
  onNavigate: (path: string) => void;
  onChangeDraft: (next: RecorderDraft) => void;
  onStartPreview: (chapter: TourChapter) => void;
  onSaved: (message: string) => void;
  onCancel: () => void;
}

export const TourRecorder: React.FC<TourRecorderProps> = ({
  draft,
  previewing,
  resolveRoute,
  onNavigate,
  onChangeDraft,
  onStartPreview,
  onSaved,
  onCancel,
}) => {
  const location = useLocation();
  const [stepIdx, setStepIdx] = useState(0);
  // 'follow' = normal clicks/navigation work and auto-capture steps (with submit protection ON by default)
  // 'edit' = live inline editing card on the real page
  // 'pick-add' = click any element on the page (intercepted) to append a new step
  // 'pick-move' = click any element on the page (intercepted) to re-anchor current step
  // 'browse' = pause recording/picking so user can navigate freely across pages
  const [toolMode, setToolMode] = useState<'follow' | 'edit' | 'pick-add' | 'pick-move' | 'browse'>(
    draft.mode === 'create' && draft.steps.length === 0 ? 'follow' : 'edit',
  );
  const [preventSubmit, setPreventSubmit] = useState(true);
  const [recordNotice, setRecordNotice] = useState<{ text: string; blocked?: boolean } | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const currentRouteRef = useRef(`${location.pathname}${location.search || ''}`);
  currentRouteRef.current = `${location.pathname}${location.search || ''}`;
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const flashNotice = useCallback((text: string, blocked = false) => {
    setRecordNotice({ text, blocked });
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setRecordNotice(null), blocked ? 3000 : 2200);
  }, []);

  useEffect(() => () => {
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
  }, []);
  const [dirty, setDirty] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showMoreStepFields, setShowMoreStepFields] = useState(false);
  const [showAdvancedStep, setShowAdvancedStep] = useState(false);
  const [showAdvancedChapter, setShowAdvancedChapter] = useState(false);
  const [customPermInput, setCustomPermInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Live highlight measurement for the active editable step
  const [targetRect, setTargetRect] = useState<RectBox | null>(null);
  const [fallbackCentered, setFallbackCentered] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const targetElRef = useRef<HTMLElement | null>(null);
  const [cardSize, setCardSize] = useState({ width: 396, height: 320 });

  // Live hover box while picking an element
  const [hoverInfo, setHoverInfo] = useState<{ rect: DOMRect; label: string; isStable: boolean } | null>(null);

  const clampedIdx = draft.steps.length === 0 ? 0 : Math.min(stepIdx, draft.steps.length - 1);
  const activeStep = draft.steps[clampedIdx] || null;
  const isPicking = (toolMode === 'pick-add' || toolMode === 'pick-move') && !previewing && !settingsOpen;
  const isFollowing = toolMode === 'follow' && !previewing && !settingsOpen;

  const updateDraft = useCallback((next: RecorderDraft) => {
    setDirty(true);
    onChangeDraft(next);
  }, [onChangeDraft]);

  const patchActiveStep = useCallback((patch: Partial<TourStep>) => {
    if (!draft.steps[clampedIdx]) return;
    const nextSteps = draft.steps.map((s, i) => (i === clampedIdx ? { ...s, ...patch } : s));
    updateDraft({ ...draft, steps: nextSteps });
  }, [draft, clampedIdx, updateDraft]);

  const navigateToStep = useCallback(async (index: number) => {
    const step = draft.steps[index];
    if (!step) return;
    setStepIdx(index);
    setShowMoreStepFields(false);
    setShowAdvancedStep(false);
    const resolved = await resolveRoute(step.route);
    const currentFull = `${location.pathname}${location.search || ''}`;
    if (currentFull !== resolved && location.pathname !== resolved) {
      onNavigate(resolved);
    }
  }, [draft.steps, resolveRoute, location.pathname, location.search, onNavigate]);

  // Navigate automatically to Step 1 when opening Edit mode on an existing chapter
  const initialNavDoneRef = useRef(false);
  useEffect(() => {
    if (initialNavDoneRef.current) return;
    initialNavDoneRef.current = true;
    if (draft.mode === 'edit' && draft.steps.length > 0) {
      void navigateToStep(0);
    }
  }, [draft.mode, draft.steps.length, navigateToStep]);

  // Measure target element for the inline editable spotlight card
  const measureActive = useCallback((shouldScroll: boolean) => {
    if (!activeStep?.selector && !activeStep?.hint) {
      targetElRef.current = null;
      setTargetRect(null);
      setFallbackCentered(true);
      return true;
    }
    const resolved = resolveTourTarget(activeStep);
    const el = resolved.element;
    if (!el) return false;
    targetElRef.current = el;
    const headerEl = document.querySelector('header.MuiAppBar-root') as HTMLElement | null;
    const headerH = headerEl ? Math.max(0, Math.ceil(headerEl.getBoundingClientRect().bottom)) : 0;
    const vp = getSafeViewport();
    if (shouldScroll) {
      scrollTargetIntoSafeView(el, { headerHeight: headerH, bottomReserve: vp.width < 640 ? 220 : 140 });
    }
    const r = el.getBoundingClientRect();
    const pad = 6;
    setTargetRect({
      top: Math.max(0, r.top - pad),
      left: Math.max(0, r.left - pad),
      right: Math.min(vp.width, r.right + pad),
      bottom: Math.min(vp.height, r.bottom + pad),
    });
    setFallbackCentered(false);
    return true;
  }, [activeStep]);

  useEffect(() => {
    if (previewing || toolMode !== 'edit' || !activeStep) {
      setTargetRect(null);
      setFallbackCentered(false);
      targetElRef.current = null;
      return;
    }
    setTargetRect(null);
    setFallbackCentered(false);
    let stopped = false;
    const startedAt = Date.now();
    let timer = 0;
    let observer: ResizeObserver | null = null;

    const attach = () => {
      if (typeof ResizeObserver === 'undefined' || !targetElRef.current) return;
      observer?.disconnect();
      observer = new ResizeObserver(() => { if (!stopped) measureActive(false); });
      observer.observe(targetElRef.current);
    };

    const attempt = (first: boolean) => {
      if (stopped) return;
      if (measureActive(first)) { attach(); return; }
      if (Date.now() - startedAt > 2400) { setFallbackCentered(true); return; }
      timer = window.setTimeout(() => attempt(true), 120);
    };
    attempt(true);

    const onUpdate = () => measureActive(false);
    window.addEventListener('resize', onUpdate);
    window.addEventListener('orientationchange', onUpdate);
    window.addEventListener('scroll', onUpdate, true);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', onUpdate);
    vv?.addEventListener('scroll', onUpdate);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      observer?.disconnect();
      window.removeEventListener('resize', onUpdate);
      window.removeEventListener('orientationchange', onUpdate);
      window.removeEventListener('scroll', onUpdate, true);
      vv?.removeEventListener('resize', onUpdate);
      vv?.removeEventListener('scroll', onUpdate);
    };
  }, [previewing, toolMode, activeStep?.id, activeStep?.route, activeStep?.selector, activeStep?.hint, measureActive]);

  useLayoutEffect(() => {
    if (cardRef.current) {
      const b = cardRef.current.getBoundingClientRect();
      if (b.width > 0 && b.height > 0) setCardSize({ width: b.width, height: b.height });
    }
  }, [activeStep?.id, showMoreStepFields, showAdvancedStep, targetRect, fallbackCentered]);

  // Element pick mode (intercepts clicks so nothing is accidentally submitted)
  useEffect(() => {
    if (!isPicking) {
      setHoverInfo(null);
      return;
    }
    const isTourUi = (target: EventTarget | null) =>
      target instanceof Element && Boolean(target.closest('[data-tour-ui]'));

    const onMouseMove = (event: MouseEvent) => {
      if (isTourUi(event.target) || !(event.target instanceof Element)) {
        setHoverInfo(null);
        return;
      }
      const picked = buildCrossScreenSelector(event.target);
      const el: Element = picked.targetEl || event.target;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) { setHoverInfo(null); return; }
      setHoverInfo({
        rect,
        label: picked.hintLabel || el.tagName.toLowerCase(),
        isStable: picked.isStable,
      });
    };

    const onClick = (event: MouseEvent) => {
      if (isTourUi(event.target) || !(event.target instanceof Element)) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();

      const picked = buildCrossScreenSelector(event.target);
      const currentRoute = `${location.pathname}${location.search || ''}`;

      if (toolMode === 'pick-move' && draft.steps[clampedIdx]) {
        const curHint = draft.steps[clampedIdx].hint;
        patchActiveStep({
          route: currentRoute,
          selector: picked.selector || undefined,
          hint: (!curHint || isFingerprintHint(curHint)) ? picked.encodedHint : curHint,
        });
        setToolMode('edit');
        setHoverInfo(null);
        return;
      }

      const nextNo = draft.steps.length + 1;
      const newStep: TourStep = {
        id: `rec_${Date.now()}_${nextNo}`,
        route: currentRoute,
        selector: picked.selector || undefined,
        hint: picked.encodedHint,
        title: picked.hintLabel ? `${picked.hintLabel}` : `第 ${nextNo} 步`,
        body: picked.hintLabel ? `点击或填写「${picked.hintLabel}」。` : '在这里填写操作说明。',
        required: false,
        interactive: true,
      };
      const nextSteps = [...draft.steps];
      const insertAt = draft.steps.length === 0 ? 0 : clampedIdx + 1;
      nextSteps.splice(insertAt, 0, newStep);
      updateDraft({ ...draft, steps: nextSteps });
      setStepIdx(insertAt);
      setToolMode('edit');
      setHoverInfo(null);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setToolMode(draft.steps.length > 0 ? 'edit' : 'browse');
      }
    };

    document.addEventListener('mousemove', onMouseMove, true);
    document.addEventListener('click', onClick, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousemove', onMouseMove, true);
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isPicking, toolMode, location.pathname, location.search, draft, clampedIdx, patchActiveStep, updateDraft]);

  // Automatic follow-along recording mode (normal clicks execute unless blocked by preventSubmit)
  useEffect(() => {
    if (!isFollowing) return;
    const isTourUi = (target: EventTarget | null) =>
      target instanceof Element && Boolean(target.closest('[data-tour-ui]'));

    const recordStepFromElement = (el: Element, kind: 'click' | 'input' | 'change', blocked: boolean) => {
      if (isPasswordField(el)) return;
      const picked = buildCrossScreenSelector(el);
      const tag = el.tagName.toLowerCase();
      const inputType = tag === 'input' ? (el.getAttribute('type') || '').toLowerCase() : '';
      // Prefer the clicked control's own label so buttons inside a container don't inherit concatenated sibling text
      const directLabel = getActionLabel(el);
      const rawLabel = directLabel || (picked.hintLabel && picked.hintLabel.toLowerCase() !== tag ? picked.hintLabel : '');
      // Skip clicking giant wrapper containers unless it carries an explicit anchor or actionable control
      if (!blocked && !picked.isStable && !['button', 'a', 'input', 'textarea', 'select'].includes(tag)) {
        const rect = el.getBoundingClientRect();
        if (rect.width > window.innerWidth * 0.85 && rect.height > window.innerHeight * 0.65) {
          return;
        }
      }
      const route = currentRouteRef.current;
      const copy = formatRecordedStepCopy(kind, rawLabel, tag, blocked, inputType);
      const curDraft = draftRef.current;
      const prev = curDraft.steps[curDraft.steps.length - 1];
      if (isDuplicateRecordedStep(prev, route, picked.selector || undefined, copy.title)) {
        if (blocked) {
          flashNotice(`已拦截「${rawLabel || '提交'}」，未写入数据库`, true);
        }
        return;
      }
      const nextNo = curDraft.steps.length + 1;
      const newStep: TourStep = {
        id: `auto_${Date.now()}_${nextNo}`,
        route,
        selector: picked.selector || undefined,
        hint: picked.encodedHint,
        title: copy.title,
        body: copy.body,
        required: false,
        interactive: kind !== 'click' || blocked,
      };
      const nextSteps = [...curDraft.steps, newStep];
      updateDraft({ ...curDraft, steps: nextSteps });
      setStepIdx(nextSteps.length - 1);
      flashNotice(
        blocked
          ? `已拦截「${rawLabel || '提交'}」，仅录为第 ${nextNo} 步`
          : `已录第 ${nextNo} 步：${copy.title}`,
        blocked,
      );
    };

    const onClick = (event: MouseEvent) => {
      if (isTourUi(event.target) || !(event.target instanceof Element)) return;
      const el = event.target;
      if (shouldSkipNoiseClick(el) || isPasswordField(el)) return;
      const check = isDangerousSubmitElement(el);
      if (check.dangerous && preventSubmit) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        recordStepFromElement(el.closest('button, [role="button"], input[type="submit"], a[href], [data-tour="rd-submit"], [data-tour="si-submit"]') || el, 'click', true);
        return;
      }
      const actionable = el.closest('button, [role="button"], [role="tab"], .MuiChip-root, .MuiFormControlLabel-root, .MuiListItemButton-root, a[href], .MuiFormControl-root, [data-tour], [data-testid], input, textarea, select');
      const target = actionable || el;
      const tag = target.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || target.classList.contains('MuiFormControl-root')) {
        recordStepFromElement(target, 'input', false);
      } else if (tag === 'select') {
        recordStepFromElement(target, 'change', false);
      } else {
        recordStepFromElement(target, 'click', false);
      }
    };

    const onChange = (event: Event) => {
      if (isTourUi(event.target) || !(event.target instanceof Element)) return;
      if (isPasswordField(event.target)) return;
      const tag = event.target.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea') {
        recordStepFromElement(event.target, 'input', false);
      } else if (tag === 'select') {
        recordStepFromElement(event.target, 'change', false);
      }
    };

    const onSubmit = (event: Event) => {
      if (isTourUi(event.target)) return;
      if (preventSubmit) {
        event.preventDefault();
        event.stopPropagation();
        flashNotice('已拦截表单提交（防误提交保护中）', true);
      }
    };

    document.addEventListener('click', onClick, true);
    document.addEventListener('change', onChange, true);
    document.addEventListener('submit', onSubmit, true);
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('change', onChange, true);
      document.removeEventListener('submit', onSubmit, true);
    };
  }, [isFollowing, preventSubmit, updateDraft, flashNotice]);

  const moveStep = (delta: -1 | 1) => {
    const target = clampedIdx + delta;
    if (target < 0 || target >= draft.steps.length) return;
    const next = [...draft.steps];
    [next[clampedIdx], next[target]] = [next[target], next[clampedIdx]];
    updateDraft({ ...draft, steps: next });
    setStepIdx(target);
  };

  const deleteActiveStep = () => {
    if (draft.steps.length <= 1) return;
    const next = draft.steps.filter((_, i) => i !== clampedIdx);
    const nextIdx = Math.min(clampedIdx, next.length - 1);
    updateDraft({ ...draft, steps: next });
    void navigateToStep(nextIdx);
  };

  const addCenteredStep = () => {
    const nextNo = draft.steps.length + 1;
    const newStep: TourStep = {
      id: `note_${Date.now()}_${nextNo}`,
      route: `${location.pathname}${location.search || ''}`,
      selector: undefined,
      title: `第 ${nextNo} 步说明`,
      body: '在这里填写操作说明。',
      required: false,
      interactive: false,
    };
    const nextSteps = [...draft.steps];
    const insertAt = draft.steps.length === 0 ? 0 : clampedIdx + 1;
    nextSteps.splice(insertAt, 0, newStep);
    updateDraft({ ...draft, steps: nextSteps });
    setStepIdx(insertAt);
    setToolMode('edit');
  };

  const handleSave = async () => {
    setError('');
    if (!draft.title.trim()) {
      setError('请先填一个向导名称');
      setSettingsOpen(true);
      return;
    }
    if (draft.steps.length === 0) {
      setError('请先在页面上点选至少 1 个元素');
      setToolMode('pick-add');
      return;
    }
    const invalidIdx = draft.steps.findIndex(s => !s.title.trim() || !s.body.trim());
    if (invalidIdx >= 0) {
      setError(`第 ${invalidIdx + 1} 步的标题和说明不能为空`);
      setToolMode('edit');
      void navigateToStep(invalidIdx);
      return;
    }

    const payload: TourChapterUpsertPayload = {
      chapter_id: draft.chapterId,
      is_builtin: draft.isBuiltin,
      title: draft.title.trim(),
      tag: draft.tag.trim() || (draft.isBuiltin ? '基础操作' : '自定义录制'),
      description: draft.desc.trim(),
      require_perms: normalizePermsList(draft.requirePerms),
      steps: draft.steps.map(stepToStepDto),
      include_in_auto_flow: draft.includeInAutoFlow,
      is_enabled: draft.isEnabled,
      sort_order: draft.sortOrder,
      change_note: draft.changeNote.trim() || undefined,
      baseline_snapshot:
        draft.isBuiltin && draft.factoryChapter
          ? chapterToSnapshotDto(draft.factoryChapter, true)
          : undefined,
    };

    setSaving(true);
    try {
      if (draft.mode === 'create') {
        await createCustomTourChapter(payload);
        onSaved(`已发布「${payload.title}」（共 ${payload.steps.length} 步）`);
      } else {
        if (!draft.chapterId) throw new Error('缺少章节 ID');
        await updateTourChapter(draft.chapterId, payload);
        onSaved(`已保存「${payload.title}」，上一版已自动备份`);
      }
    } catch (e: any) {
      setError(e?.message || '保存失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  const handleExportDraft = () => {
    if (draft.steps.length === 0) {
      setError('当前还没有录制步骤，无法导出');
      return;
    }
    const snap = chapterToExportSnapshot({
      id: draft.chapterId || `draft_${Date.now()}`,
      title: draft.title.trim() || '未命名录制向导',
      tag: draft.tag.trim() || '自定义录制',
      desc: draft.desc,
      requirePerm: draft.requirePerms.length > 0 ? draft.requirePerms : undefined,
      steps: draft.steps,
      isBuiltin: draft.isBuiltin,
      isEnabled: draft.isEnabled,
      includeInAutoFlow: draft.includeInAutoFlow,
      sortOrder: draft.sortOrder,
    });
    const fileTitle = sanitizeFilenamePart(snap.title);
    downloadTourJson(`labflow-tour-${fileTitle}.json`, buildExportBundle([snap]));
    flashNotice(`已导出「${snap.title}」（${snap.steps.length} 步）`, false);
  };

  const handleClose = () => {
    if (dirty && !window.confirm('还有未保存的修改，确定退出吗？')) return;
    onCancel();
  };

  const handlePreview = () => {
    if (draft.steps.length === 0) {
      setError('请先添加至少 1 个步骤再试播');
      return;
    }
    setSettingsOpen(false);
    setToolMode('edit');
    onStartPreview({
      id: draft.chapterId || 'draft_preview',
      title: draft.title.trim() || '未命名向导',
      tag: draft.tag.trim() || '试播',
      desc: draft.desc,
      steps: draft.steps,
    });
  };

  const selectedAudienceLabel = useMemo(() => {
    if (draft.requirePerms.length === 0) return '全员可见';
    const hit = AUDIENCE_PRESETS.find(
      p => p.perms.length === draft.requirePerms.length && p.perms.every(k => draft.requirePerms.includes(k)),
    );
    return hit ? hit.label : `指定权限(${draft.requirePerms.length})`;
  }, [draft.requirePerms]);

  if (previewing) return null;

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const isNarrow = vw < 600;
  const bottomBarReserve = isNarrow ? 112 : 76;

  // Position the inline editable card right next to the highlighted element
  let cardStyle: React.CSSProperties;
  if (!targetRect) {
    cardStyle = { top: '46%', left: '50%', transform: 'translate(-50%, -50%)' };
  } else if (isNarrow) {
    const pinTop = targetRect.bottom > vh * 0.55;
    cardStyle = pinTop ? { top: 12, left: 12 } : { bottom: bottomBarReserve + 8, left: 12 };
  } else {
    const margin = 12;
    const availH = vh - bottomBarReserve;
    const spaceBelow = availH - targetRect.bottom;
    const spaceAbove = targetRect.top;
    const spaceRight = vw - targetRect.right;
    const spaceLeft = targetRect.left;

    if (spaceBelow >= cardSize.height + 16) {
      cardStyle = {
        top: targetRect.bottom + margin,
        left: Math.min(Math.max(margin, targetRect.left), Math.max(margin, vw - cardSize.width - margin)),
      };
    } else if (spaceAbove >= cardSize.height + 16) {
      cardStyle = {
        top: Math.max(margin, targetRect.top - cardSize.height - margin),
        left: Math.min(Math.max(margin, targetRect.left), Math.max(margin, vw - cardSize.width - margin)),
      };
    } else if (spaceRight >= cardSize.width + 16) {
      cardStyle = {
        top: Math.min(Math.max(margin, targetRect.top), Math.max(margin, availH - cardSize.height - margin)),
        left: targetRect.right + margin,
      };
    } else if (spaceLeft >= cardSize.width + 16) {
      cardStyle = {
        top: Math.min(Math.max(margin, targetRect.top), Math.max(margin, availH - cardSize.height - margin)),
        left: Math.max(margin, targetRect.left - cardSize.width - margin),
      };
    } else {
      cardStyle = { top: margin, right: margin };
    }
  }

  const dimSx = {
    position: 'fixed',
    bgcolor: 'rgba(15, 23, 42, 0.36)',
    zIndex: 1220,
    transition: 'all 0.14s ease',
  } as const;

  return (
    <Portal>
      {/* Inline WYSIWYG spotlight when editing a step on the real page */}
      {toolMode === 'edit' && activeStep && (
        <>
          {targetRect ? (
            <>
              <Box sx={{ ...dimSx, top: 0, left: 0, width: vw, height: Math.max(0, targetRect.top) }} />
              <Box sx={{ ...dimSx, top: targetRect.bottom, left: 0, width: vw, height: Math.max(0, vh - targetRect.bottom) }} />
              <Box sx={{ ...dimSx, top: targetRect.top, left: 0, width: Math.max(0, targetRect.left), height: Math.max(0, targetRect.bottom - targetRect.top) }} />
              <Box sx={{ ...dimSx, top: targetRect.top, left: targetRect.right, width: Math.max(0, vw - targetRect.right), height: Math.max(0, targetRect.bottom - targetRect.top) }} />
              <Box sx={{
                position: 'fixed',
                pointerEvents: 'none',
                zIndex: 1221,
                top: targetRect.top,
                left: targetRect.left,
                width: Math.max(0, targetRect.right - targetRect.left),
                height: Math.max(0, targetRect.bottom - targetRect.top),
                borderRadius: '6px',
                border: '2px solid #1976d2',
                boxShadow: '0 0 0 4px rgba(25, 118, 210, 0.24)',
              }} />
            </>
          ) : (
            <Box sx={{ ...dimSx, inset: 0 }} />
          )}

          {/* Direct Inline Editable Bubble */}
          <Paper
            ref={cardRef}
            elevation={14}
            data-tour-ui="inline-editor"
            sx={{
              position: 'fixed',
              zIndex: 1255,
              width: 'min(404px, calc(100vw - 24px))',
              maxHeight: `calc(100vh - ${bottomBarReserve + 24}px)`,
              overflowY: 'auto',
              p: 1.75,
              borderRadius: '10px',
              border: '2px solid #1976d2',
              bgcolor: '#fff',
              ...cardStyle,
            }}
          >
            {/* Step header: jump dropdown + order arrows */}
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mb: 1.25 }}>
              <Chip label={`第 ${clampedIdx + 1}/${draft.steps.length} 步`} size="small" color="primary" />
              <TextField
                select
                size="small"
                value={clampedIdx}
                onChange={e => void navigateToStep(Number(e.target.value))}
                sx={{
                  flex: 1,
                  minWidth: 0,
                  '& .MuiSelect-select': { py: 0.4, fontSize: 12, fontWeight: 600 },
                }}
              >
                {draft.steps.map((s, i) => (
                  <MenuItem key={`${s.id}-${i}`} value={i} sx={{ fontSize: 13 }}>
                    {i + 1}. {s.title || '未命名步骤'}
                  </MenuItem>
                ))}
              </TextField>
              <Tooltip title="前移此步">
                <span>
                  <IconButton size="small" disabled={clampedIdx === 0} onClick={() => moveStep(-1)}>
                    <ArrowUpwardIcon sx={{ fontSize: 16 }} />
                  </IconButton>
                </span>
              </Tooltip>
              <Tooltip title="后移此步">
                <span>
                  <IconButton size="small" disabled={clampedIdx === draft.steps.length - 1} onClick={() => moveStep(1)}>
                    <ArrowDownwardIcon sx={{ fontSize: 16 }} />
                  </IconButton>
                </span>
              </Tooltip>
            </Box>

            {fallbackCentered && (
              <Alert severity="info" sx={{ mb: 1, py: 0.25, fontSize: 12 }}>
                此步骤在当前页面无可见控件，已居中显示（可点下方「重选位置」绑定控件）。
              </Alert>
            )}

            {(() => {
              const fp = decodeTargetFingerprint(activeStep.hint);
              const hasStableAnchor = Boolean(
                activeStep.selector
                && (/\[data-tour=|\[data-testid=|\[aria-label=|\[name=|^#/.test(activeStep.selector)),
              );
              if (fp || hasStableAnchor) {
                return (
                  <Typography variant="caption" color="success.main" sx={{ display: 'block', mb: 0.75, fontWeight: 500 }}>
                    ✓ 跨屏自适应定位{fp ? `（${describeTargetFingerprint(fp)}）` : '（内置稳定锚点）'}
                  </Typography>
                );
              }
              if (activeStep.selector) {
                return (
                  <Typography variant="caption" color="warning.dark" sx={{ display: 'block', mb: 0.75 }}>
                    ⚠ 仅结构路径，建议点「重选位置」选中具体按钮或输入框以自动适配手机端
                  </Typography>
                );
              }
              return null;
            })()}

            <Stack spacing={1.25}>
              <TextField
                size="small"
                fullWidth
                label="标题"
                placeholder="例如：填写样品批号"
                value={activeStep.title}
                onChange={e => patchActiveStep({ title: e.target.value })}
              />
              <TextField
                size="small"
                fullWidth
                multiline
                minRows={2}
                maxRows={5}
                label="操作说明"
                placeholder="用一两句话告诉同事这里要做什么"
                value={activeStep.body}
                onChange={e => patchActiveStep({ body: e.target.value })}
              />
            </Stack>

            {/* Optional extra hints hidden by default to stay effortless */}
            <Box sx={{ mt: 0.75, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <Button
                size="small"
                color="inherit"
                sx={{ px: 0.5, fontSize: 12, color: 'text.secondary' }}
                endIcon={showMoreStepFields ? <ExpandLessIcon /> : <ExpandMoreIcon />}
                onClick={() => setShowMoreStepFields(v => !v)}
              >
                补充提示（选填）
              </Button>
              <Box sx={{ display: 'flex', gap: 0.25 }}>
                <Tooltip title="在页面上点选别的控件作为此步高亮位置">
                  <Button
                    size="small"
                    startIcon={<GpsFixedIcon sx={{ fontSize: 15 }} />}
                    onClick={() => setToolMode('pick-move')}
                    sx={{ fontSize: 12 }}
                  >
                    重选位置
                  </Button>
                </Tooltip>
                <Tooltip title={draft.steps.length <= 1 ? '至少保留 1 步' : '删除当前步骤'}>
                  <span>
                    <IconButton
                      size="small"
                      color="error"
                      disabled={draft.steps.length <= 1}
                      onClick={deleteActiveStep}
                      aria-label="删除当前步骤"
                    >
                      <DeleteOutlineIcon fontSize="small" />
                    </IconButton>
                  </span>
                </Tooltip>
              </Box>
            </Box>

            <Collapse in={showMoreStepFields}>
              <Stack spacing={1} sx={{ mt: 1, p: 1.25, borderRadius: '6px', bgcolor: '#f6f8fb', border: '1px solid #e2e8f0' }}>
                <TextField
                  size="small"
                  fullWidth
                  label="怎么填"
                  value={activeStep.how || ''}
                  onChange={e => patchActiveStep({ how: e.target.value || undefined })}
                />
                <TextField
                  size="small"
                  fullWidth
                  label="示例"
                  value={activeStep.example || ''}
                  onChange={e => patchActiveStep({ example: e.target.value || undefined })}
                />
                <TextField
                  size="small"
                  fullWidth
                  label="注意事项"
                  value={activeStep.pitfall || ''}
                  onChange={e => patchActiveStep({ pitfall: e.target.value || undefined })}
                />
                <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap' }}>
                  <FormControlLabel
                    control={
                      <Checkbox
                        size="small"
                        checked={Boolean(activeStep.required)}
                        onChange={(_, checked) => patchActiveStep({ required: checked })}
                      />
                    }
                    label={<Typography variant="caption">标为必填</Typography>}
                  />
                  <FormControlLabel
                    control={
                      <Checkbox
                        size="small"
                        checked={Boolean(activeStep.interactive)}
                        onChange={(_, checked) => patchActiveStep({ interactive: checked })}
                      />
                    }
                    label={<Typography variant="caption">允许框内体验操作</Typography>}
                  />
                </Box>
                <Button
                  size="small"
                  color="inherit"
                  sx={{ alignSelf: 'flex-start', p: 0, fontSize: 11, color: 'text.disabled' }}
                  onClick={() => setShowAdvancedStep(v => !v)}
                >
                  {showAdvancedStep ? '收起高级定位' : '高级定位（一般无需修改）'}
                </Button>
                <Collapse in={showAdvancedStep}>
                  <Stack spacing={1} sx={{ pt: 0.5 }}>
                    <TextField
                      size="small"
                      fullWidth
                      label="页面路径"
                      value={activeStep.route}
                      onChange={e => patchActiveStep({ route: e.target.value })}
                    />
                    <TextField
                      size="small"
                      fullWidth
                      label="定位表达式（留空则居中）"
                      value={activeStep.selector || ''}
                      onChange={e => patchActiveStep({ selector: e.target.value || undefined })}
                    />
                  </Stack>
                </Collapse>
              </Stack>
            </Collapse>

            <Divider sx={{ my: 1.25 }} />

            <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1 }}>
              <Button
                size="small"
                variant="outlined"
                startIcon={<ArrowBackIcon />}
                disabled={clampedIdx === 0}
                onClick={() => void navigateToStep(clampedIdx - 1)}
              >
                上一步
              </Button>
              <Button
                size="small"
                variant="outlined"
                endIcon={<ArrowForwardIcon />}
                disabled={clampedIdx === draft.steps.length - 1}
                onClick={() => void navigateToStep(clampedIdx + 1)}
              >
                下一步
              </Button>
            </Box>
          </Paper>
        </>
      )}

      {/* Hover highlight while picking a page control */}
      {isPicking && hoverInfo && (
        <Box
          sx={{
            position: 'fixed',
            pointerEvents: 'none',
            zIndex: 1260,
            top: hoverInfo.rect.top - 2,
            left: hoverInfo.rect.left - 2,
            width: hoverInfo.rect.width + 4,
            height: hoverInfo.rect.height + 4,
            border: `2px dashed ${hoverInfo.isStable ? '#1976d2' : '#ed6c02'}`,
            bgcolor: hoverInfo.isStable ? 'rgba(25, 118, 210, 0.12)' : 'rgba(237, 108, 2, 0.12)',
            borderRadius: '4px',
          }}
        >
          <Box
            sx={{
              position: 'absolute',
              top: -24,
              left: 0,
              px: 0.75,
              py: 0.25,
              borderRadius: '4px',
              bgcolor: hoverInfo.isStable ? '#1976d2' : '#ed6c02',
              color: '#fff',
              fontSize: 11,
              fontWeight: 600,
              whiteSpace: 'nowrap',
              maxWidth: 280,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {toolMode === 'pick-move' ? '点此换位置' : '点此加一步'} · {hoverInfo.label}
          </Box>
        </Box>
      )}

      {/* Non-blocking live recording feedback badge */}
      {recordNotice && (
        <Paper
          elevation={6}
          data-tour-ui="record-notice"
          sx={{
            position: 'fixed',
            top: 16,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 1350,
            pointerEvents: 'none',
            px: 1.75,
            py: 0.75,
            borderRadius: '999px',
            border: '1.5px solid',
            borderColor: recordNotice.blocked ? 'warning.main' : 'success.main',
            bgcolor: recordNotice.blocked ? '#fff8e1' : '#f0fdf4',
            color: recordNotice.blocked ? '#9a3412' : '#166534',
            maxWidth: 'calc(100vw - 24px)',
          }}
        >
          <Typography variant="caption" fontWeight={700} noWrap>
            {recordNotice.text}
          </Typography>
        </Paper>
      )}

      {/* Compact floating control bar (single-row pill on desktop, wrapped 2-row card on narrow screens) */}
      <Paper
        elevation={10}
        data-tour-ui="recorder-bar"
        sx={{
          position: 'fixed',
          bottom: { xs: 'calc(10px + env(safe-area-inset-bottom, 0px))', sm: 14 },
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 1280,
          px: { xs: 1.25, sm: 1.5 },
          py: { xs: 0.75, sm: 0.85 },
          borderRadius: { xs: '14px', sm: '999px' },
          border: '1.5px solid',
          borderColor: isFollowing ? 'error.main' : isPicking ? 'warning.main' : 'primary.main',
          bgcolor: '#fff',
          width: { xs: 'calc(100vw - 20px)', sm: 'auto' },
          maxWidth: { xs: 'calc(100vw - 20px)', sm: 'calc(100vw - 24px)' },
          boxSizing: 'border-box',
          display: 'flex',
          alignItems: 'center',
          justifyContent: { xs: 'center', sm: 'flex-start' },
          columnGap: { xs: 0.5, sm: 0.85 },
          rowGap: { xs: 0.5, sm: 0 },
          flexWrap: { xs: 'wrap', sm: 'nowrap' },
          overflowX: { xs: 'visible', sm: 'auto' },
        }}
      >
        <Typography
          variant="caption"
          fontWeight={700}
          noWrap
          sx={{
            px: { xs: 0.5, sm: 0.65 },
            color: isFollowing ? 'error.main' : isPicking ? 'warning.dark' : 'text.primary',
            flexBasis: { xs: '100%', sm: 'auto' },
            textAlign: { xs: 'center', sm: 'left' },
            maxWidth: { xs: '100%', sm: 220 },
          }}
        >
          {isFollowing
            ? `● 跟录中 · 已录 ${draft.steps.length} 步`
            : toolMode === 'pick-move'
              ? '点页面控件换位置（Esc 取消）'
              : toolMode === 'pick-add'
                ? '点选加一步（不会误触）'
                : toolMode === 'browse'
                  ? '切页浏览中'
                  : `${draft.title || '新向导'}${draft.steps.length ? ` · ${draft.steps.length} 步` : ''}`}
        </Typography>

        {error && (
          <Chip
            size="small"
            color="error"
            label={error}
            onDelete={() => setError('')}
            sx={{ flexShrink: 0, maxWidth: '100%' }}
          />
        )}

        {isFollowing ? (
          <>
            <Tooltip title={preventSubmit ? '已开启：点击提交/删除/保存/审批/取样等写库按钮时仅记录步骤，不真实提交' : '已关闭：点击写库按钮会真实提交到当前数据库，请确认处于测试库'}>
              <Chip
                size="small"
                icon={<ShieldOutlinedIcon sx={{ fontSize: 15 }} />}
                label={preventSubmit ? '防误提交:开' : '防误提交:关'}
                color={preventSubmit ? 'success' : 'warning'}
                variant={preventSubmit ? 'filled' : 'outlined'}
                onClick={() => {
                  if (preventSubmit && !window.confirm('关闭「防误提交」后，跟录时点击提交/删除/审批等按钮会真实写入当前数据库。\n\n确定要关闭吗？')) {
                    return;
                  }
                  setPreventSubmit(v => !v);
                }}
                sx={{ flexShrink: 0, fontWeight: 700 }}
              />
            </Tooltip>
            <Button
              size="small"
              variant="outlined"
              onClick={() => setToolMode('pick-add')}
              sx={{ borderRadius: '999px', whiteSpace: 'nowrap', flexShrink: 0, minWidth: 0, px: { xs: 0.9, sm: 1.1 } }}
            >
              点选
            </Button>
            <Button
              size="small"
              variant="outlined"
              color="error"
              startIcon={<StopIcon />}
              onClick={() => setToolMode(draft.steps.length > 0 ? 'edit' : 'browse')}
              sx={{ borderRadius: '999px', whiteSpace: 'nowrap', flexShrink: 0, minWidth: 0, px: { xs: 0.9, sm: 1.1 } }}
            >
              停止并编辑
            </Button>
          </>
        ) : isPicking ? (
          <>
            <Button
              size="small"
              variant="outlined"
              color="error"
              startIcon={<FiberManualRecordIcon sx={{ fontSize: 12 }} />}
              onClick={() => setToolMode('follow')}
              sx={{ borderRadius: '999px', whiteSpace: 'nowrap', flexShrink: 0, minWidth: 0, px: { xs: 0.9, sm: 1.1 } }}
            >
              切跟录
            </Button>
            <Button
              size="small"
              variant="outlined"
              onClick={() => setToolMode('browse')}
              sx={{ borderRadius: '999px', whiteSpace: 'nowrap', flexShrink: 0, minWidth: 0, px: { xs: 0.9, sm: 1.1 } }}
            >
              先去切页
            </Button>
            {draft.steps.length > 0 && (
              <Button
                size="small"
                variant="text"
                onClick={() => setToolMode('edit')}
                sx={{ borderRadius: '999px', whiteSpace: 'nowrap', flexShrink: 0, minWidth: 0, px: { xs: 0.85, sm: 1 } }}
              >
                返回编辑
              </Button>
            )}
          </>
        ) : (
          <>
            <Button
              size="small"
              variant="outlined"
              color="error"
              startIcon={<FiberManualRecordIcon sx={{ fontSize: 12 }} />}
              onClick={() => setToolMode('follow')}
              sx={{ borderRadius: '999px', whiteSpace: 'nowrap', flexShrink: 0, minWidth: 0, px: { xs: 0.9, sm: 1.1 } }}
            >
              跟录
            </Button>
            <Button
              size="small"
              variant="text"
              startIcon={toolMode === 'browse' ? <TouchAppIcon /> : <AddIcon />}
              onClick={() => setToolMode('pick-add')}
              sx={{ borderRadius: '999px', whiteSpace: 'nowrap', flexShrink: 0, minWidth: 0, px: { xs: 0.85, sm: 1 } }}
            >
              加一步
            </Button>
            <Button
              size="small"
              variant="text"
              onClick={() => setToolMode(toolMode === 'browse' ? (draft.steps.length > 0 ? 'edit' : 'follow') : 'browse')}
              sx={{ borderRadius: '999px', whiteSpace: 'nowrap', flexShrink: 0, minWidth: 0, px: { xs: 0.8, sm: 1 } }}
            >
              {toolMode === 'browse' ? '继续编辑' : '切页'}
            </Button>
          </>
        )}

        <Button
          size="small"
          variant="text"
          startIcon={<SettingsIcon />}
          onClick={() => { if (isPicking || isFollowing) setToolMode('browse'); setSettingsOpen(true); }}
          sx={{ borderRadius: '999px', whiteSpace: 'nowrap', flexShrink: 0, minWidth: 0, px: { xs: 0.8, sm: 1 } }}
        >
          设置
        </Button>

        <Button
          size="small"
          variant="text"
          color="success"
          startIcon={<PlayArrowIcon />}
          disabled={draft.steps.length === 0}
          onClick={handlePreview}
          sx={{ borderRadius: '999px', whiteSpace: 'nowrap', flexShrink: 0, minWidth: 0, px: { xs: 0.8, sm: 1 } }}
        >
          试播
        </Button>

        <Tooltip title="导出当前草稿为 JSON 文件（可发给 AI 润色文案后再导入）">
          <span>
            <IconButton
              size="small"
              aria-label="导出向导草稿"
              disabled={draft.steps.length === 0}
              onClick={handleExportDraft}
              sx={{ flexShrink: 0 }}
            >
              <DownloadIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>

        <Button
          size="small"
          variant="contained"
          startIcon={<SaveIcon />}
          disabled={saving}
          onClick={() => void handleSave()}
          sx={{ borderRadius: '999px', whiteSpace: 'nowrap', flexShrink: 0, minWidth: 0, px: { xs: 1.15, sm: 1.6 } }}
        >
          {saving ? '保存中' : '保存'}
        </Button>

        <IconButton size="small" aria-label="退出编辑" onClick={handleClose} sx={{ flexShrink: 0 }}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </Paper>

      {/* Lightweight Chapter Settings Dialog (only opened when user clicks 设置 or forgets title) */}
      <Dialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        maxWidth="xs"
        fullWidth
        data-tour-ui="settings-dialog"
        PaperProps={{ sx: { borderRadius: '10px' } }}
      >
        <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', pb: 1 }}>
          <Typography variant="subtitle1" fontWeight={700}>
            {draft.mode === 'create' ? '向导基本设置' : '章节设置'}
          </Typography>
          <IconButton size="small" onClick={() => setSettingsOpen(false)} aria-label="关闭">
            <CloseIcon fontSize="small" />
          </IconButton>
        </DialogTitle>
        <DialogContent dividers>
          {error && <Alert severity="error" sx={{ mb: 1.5 }} onClose={() => setError('')}>{error}</Alert>}
          <Stack spacing={1.5}>
            <TextField
              size="small"
              required
              fullWidth
              label="向导名称"
              placeholder="例如：质谱样品登记指南"
              value={draft.title}
              onChange={e => updateDraft({ ...draft, title: e.target.value })}
            />
            <TextField
              size="small"
              fullWidth
              label="一句话简介（选填）"
              placeholder="告诉同事这一章讲什么"
              value={draft.desc}
              onChange={e => updateDraft({ ...draft, desc: e.target.value })}
            />
            <Box>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.75, fontWeight: 600 }}>
                谁能看到（当前：{selectedAudienceLabel}）
              </Typography>
              <Box sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap' }}>
                {AUDIENCE_PRESETS.map(preset => {
                  const selected = preset.perms.length === 0
                    ? draft.requirePerms.length === 0
                    : preset.perms.every(p => draft.requirePerms.includes(p)) && draft.requirePerms.length === preset.perms.length;
                  return (
                    <Chip
                      key={preset.label}
                      label={preset.label}
                      size="small"
                      color={selected ? 'primary' : 'default'}
                      variant={selected ? 'filled' : 'outlined'}
                      onClick={() => updateDraft({ ...draft, requirePerms: [...preset.perms] })}
                    />
                  );
                })}
              </Box>
            </Box>
            <Box sx={{ display: 'grid', gap: 0.25 }}>
              <FormControlLabel
                control={
                  <Switch
                    size="small"
                    checked={draft.isEnabled}
                    onChange={(_, checked) => updateDraft({ ...draft, isEnabled: checked })}
                  />
                }
                label={<Typography variant="body2">启用（员工可见）</Typography>}
              />
              <FormControlLabel
                control={
                  <Switch
                    size="small"
                    checked={draft.includeInAutoFlow}
                    onChange={(_, checked) => updateDraft({ ...draft, includeInAutoFlow: checked })}
                  />
                }
                label={<Typography variant="body2">加入首次自动引导</Typography>}
              />
            </Box>
            {draft.mode === 'edit' && (
              <TextField
                size="small"
                fullWidth
                label="修改备注（选填）"
                placeholder="保存时会自动备份上一版"
                value={draft.changeNote}
                onChange={e => updateDraft({ ...draft, changeNote: e.target.value })}
              />
            )}
            <Button
              size="small"
              color="inherit"
              onClick={addCenteredStep}
              startIcon={<AddIcon />}
              sx={{ alignSelf: 'flex-start' }}
            >
              插入一页居中文字说明
            </Button>
            <Button
              size="small"
              color="inherit"
              sx={{ alignSelf: 'flex-start', p: 0, fontSize: 11, color: 'text.disabled' }}
              onClick={() => setShowAdvancedChapter(v => !v)}
            >
              {showAdvancedChapter ? '收起高级选项' : '高级选项（标签 / 排序 / 权限键）'}
            </Button>
            <Collapse in={showAdvancedChapter}>
              <Stack spacing={1.25} sx={{ pt: 0.5 }}>
                <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 90px', gap: 1 }}>
                  <TextField
                    size="small"
                    label="分类标签"
                    value={draft.tag}
                    onChange={e => updateDraft({ ...draft, tag: e.target.value })}
                  />
                  <TextField
                    size="small"
                    type="number"
                    label="排序"
                    value={draft.sortOrder}
                    onChange={e => updateDraft({ ...draft, sortOrder: Number(e.target.value) || 100 })}
                  />
                </Box>
                <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap' }}>
                  {draft.requirePerms.map(perm => (
                    <Chip
                      key={perm}
                      label={perm}
                      size="small"
                      onDelete={() => updateDraft({ ...draft, requirePerms: draft.requirePerms.filter(p => p !== perm) })}
                    />
                  ))}
                </Box>
                <TextField
                  size="small"
                  fullWidth
                  placeholder="输入权限键后回车"
                  value={customPermInput}
                  onChange={e => setCustomPermInput(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && customPermInput.trim()) {
                      e.preventDefault();
                      updateDraft({
                        ...draft,
                        requirePerms: normalizePermsList([...draft.requirePerms, customPermInput.trim()]),
                      });
                      setCustomPermInput('');
                    }
                  }}
                />
              </Stack>
            </Collapse>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setSettingsOpen(false)}>完成</Button>
        </DialogActions>
      </Dialog>
    </Portal>
  );
};

export const TourRevisionDialog: React.FC<{
  chapter: MergedTourChapter | null;
  onRolledBack: (message: string) => void;
  onClose: () => void;
}> = ({ chapter, onRolledBack, onClose }) => {
  const [revisions, setRevisions] = useState<TourChapterRevisionDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!chapter) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    getTourChapterRevisions(chapter.id)
      .then(list => { if (!cancelled) setRevisions(list); })
      .catch((e: any) => { if (!cancelled) setError(e?.message || '读取历史备份失败'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [chapter]);

  const handleRollback = async (rev: TourChapterRevisionDto) => {
    if (!chapter) return;
    if (!window.confirm(`确定回滚「${chapter.title}」到 v${rev.revision_no} 吗？\n\n当前版本也会在回滚前自动备份，不会丢失。`)) {
      return;
    }
    setBusyId(rev.id);
    setError('');
    try {
      await rollbackTourChapter(chapter.id, rev.id);
      onRolledBack(`已回滚至 v${rev.revision_no}（当前版已自动备份）`);
    } catch (e: any) {
      setError(e?.message || '回滚失败');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Dialog open={Boolean(chapter)} onClose={onClose} maxWidth="sm" fullWidth data-tour-ui="revision-dialog" PaperProps={{ sx: { borderRadius: '10px' } }}>
      <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <HistoryIcon color="info" />
          <Typography variant="subtitle1" fontWeight={700}>历史备份：{chapter?.title}</Typography>
        </Box>
        <IconButton size="small" onClick={onClose} aria-label="关闭"><CloseIcon fontSize="small" /></IconButton>
      </DialogTitle>
      <DialogContent dividers>
        {error && <Alert severity="error" sx={{ mb: 1.5 }}>{error}</Alert>}
        {loading ? (
          <Typography variant="body2" color="text.secondary" sx={{ py: 3, textAlign: 'center' }}>加载中…</Typography>
        ) : revisions.length === 0 ? (
          <Typography variant="body2" color="text.secondary" sx={{ py: 3, textAlign: 'center' }}>暂无历史备份。</Typography>
        ) : (
          <Stack spacing={1}>
            {revisions.map(rev => {
              const expanded = expandedId === rev.id;
              return (
                <Paper key={rev.id} variant="outlined" sx={{ p: 1.25 }}>
                  <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                    <Box sx={{ minWidth: 0 }}>
                      <Stack direction="row" spacing={0.75} alignItems="center" flexWrap="wrap">
                        <Chip
                          label={rev.revision_no === 0 ? 'v0 初始版' : `v${rev.revision_no}`}
                          size="small"
                          color={rev.revision_no === 0 ? 'default' : 'info'}
                          variant="outlined"
                        />
                        <Typography variant="body2" fontWeight={700}>{rev.snapshot.title}</Typography>
                        <Typography variant="caption" color="text.secondary">{rev.snapshot.steps.length} 步</Typography>
                      </Stack>
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25 }}>
                        {rev.change_note || '自动备份'} · {rev.saved_at}
                      </Typography>
                    </Box>
                    <Stack direction="row" spacing={0.5}>
                      <Button
                        size="small"
                        endIcon={expanded ? <ExpandLessIcon /> : <ExpandMoreIcon />}
                        onClick={() => setExpandedId(expanded ? null : rev.id)}
                      >
                        步骤
                      </Button>
                      <Button
                        size="small"
                        variant="outlined"
                        color="warning"
                        startIcon={<RestoreIcon />}
                        disabled={busyId !== null}
                        onClick={() => void handleRollback(rev)}
                      >
                        {busyId === rev.id ? '恢复中' : '恢复'}
                      </Button>
                    </Stack>
                  </Box>
                  <Collapse in={expanded}>
                    <Divider sx={{ my: 0.75 }} />
                    <Box sx={{ display: 'grid', gap: 0.5 }}>
                      {rev.snapshot.steps.map((s, idx) => (
                        <Typography key={`${rev.id}-${idx}`} variant="caption" color="text.secondary">
                          {idx + 1}. <strong>{s.title}</strong> — {s.body}
                        </Typography>
                      ))}
                    </Box>
                  </Collapse>
                </Paper>
              );
            })}
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>关闭</Button>
      </DialogActions>
    </Dialog>
  );
};
