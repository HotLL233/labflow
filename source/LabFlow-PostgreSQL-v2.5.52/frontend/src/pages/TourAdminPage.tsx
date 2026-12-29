import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, Box, Button, Checkbox, Chip, CircularProgress, Dialog, DialogActions,
  DialogContent, DialogTitle, Divider, FormControl, FormControlLabel, IconButton,
  InputLabel, MenuItem, Paper, Radio, RadioGroup, Select, Snackbar, Stack, Switch,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField,
  Tooltip, Typography, useMediaQuery, useTheme,
} from '@mui/material';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import DownloadIcon from '@mui/icons-material/Download';
import EditIcon from '@mui/icons-material/Edit';
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';
import GroupOutlinedIcon from '@mui/icons-material/GroupOutlined';
import HistoryIcon from '@mui/icons-material/History';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import RefreshIcon from '@mui/icons-material/Refresh';
import RestoreIcon from '@mui/icons-material/Restore';
import UploadIcon from '@mui/icons-material/Upload';
import VisibilityOutlinedIcon from '@mui/icons-material/VisibilityOutlined';
import { getRoles } from '../api/client';
import {
  DEFAULT_TOUR_POLICY,
  deleteCustomTourChapter,
  getTourChapters,
  getTourPolicy,
  resetBuiltinTourChapter,
  saveTourPolicy,
  type TourAudienceMode,
  type TourChaptersBundleDto,
  type TourGlobalPolicy,
} from '../api/tour';
import ManageWorkspace, { ManagePageHeader } from '../components/ManageWorkspace';
import { TOUR_CHAPTERS } from '../components/tour/chapters';
import { useTour } from '../components/tour/TourProvider';
import {
  buildExportBundle,
  chapterToExportSnapshot,
  downloadTourJson,
  sanitizeFilenamePart,
} from '../components/tour/tourTransfer';
import {
  mergeTourChapters,
  simulateRoleVisibleChapters,
  type MergedTourChapter,
} from '../components/tour/types';
import type { RoleWithPermissions } from '../types';
import { roleBusinessIdentity, rolePurpose } from '../utils/roleIdentity';
import { useUser } from '../UserContext';

type SourceFilter = 'all' | 'builtin' | 'custom' | 'disabled';

function rolePurposeText(role: RoleWithPermissions): string {
  const p = rolePurpose(role);
  if (p === 'public_rd') return '研发公共';
  if (p === 'public_analysis') return '分析公共';
  if (role.is_public_account) return '公共账号';
  return '个人账号';
}

function isRdRole(role: RoleWithPermissions): boolean {
  const key = roleBusinessIdentity(role);
  return key === 'rd_sender' || key === 'rd_leader' || rolePurpose(role) === 'public_rd' || role.name.includes('研发');
}

function isAnalysisRole(role: RoleWithPermissions): boolean {
  const key = roleBusinessIdentity(role);
  return key === 'analyst' || key === 'analysis_leader' || rolePurpose(role) === 'public_analysis' || role.name.includes('分析');
}

function defaultPermSummary(ch: MergedTourChapter): string {
  const perms = !ch.requirePerm ? [] : Array.isArray(ch.requirePerm) ? ch.requirePerm : [ch.requirePerm];
  if (perms.length === 0) return '全员按步骤权限自动匹配';
  if (perms.includes('entry:sample') && perms.length === 1) return '研发送样入口权限';
  if (perms.includes('entry:workload') && perms.length === 1) return '分析检测入口权限';
  if (perms.includes('entry:sample-info') && perms.length === 1) return '样品信息登记权限';
  if (perms.some(p => p.startsWith('manage:')) || perms.includes('admin:only')) return '对应管理权限';
  if (perms.some(p => p.startsWith('stats:'))) return '对应统计权限';
  return `按 ${perms.length} 项权限自动匹配`;
}

const TourAdminPage: React.FC = () => {
  const { user } = useUser();
  const tour = useTour();
  const theme = useTheme();
  const belowLg = useMediaQuery(theme.breakpoints.down('lg'));
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const sync = () => {
      const next = Math.round(el.clientWidth);
      if (next > 0) setContainerWidth(prev => (prev === next ? prev : next));
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const mobile = containerWidth > 0 ? containerWidth < 940 : belowLg;

  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [bundle, setBundle] = useState<TourChaptersBundleDto>({ chapters: [], revision_counts: {} });
  const [policy, setPolicy] = useState<TourGlobalPolicy>(DEFAULT_TOUR_POLICY);
  const [roles, setRoles] = useState<RoleWithPermissions[]>([]);

  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [keyword, setKeyword] = useState('');
  const [previewRoleId, setPreviewRoleId] = useState<number>(0);
  const [previewOnlyVisible, setPreviewOnlyVisible] = useState(false);

  const [audienceEditing, setAudienceEditing] = useState<{
    chapter: MergedTourChapter;
    mode: TourAudienceMode;
    roleIds: number[];
    roleSearch: string;
  } | null>(null);

  const [snack, setSnack] = useState<{ open: boolean; msg: string; sev: 'success' | 'error' }>({
    open: false,
    msg: '',
    sev: 'success',
  });

  const updateLocalPolicyRef = useRef(tour.updateLocalPolicy);
  updateLocalPolicyRef.current = tour.updateLocalPolicy;

  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [chaptersRes, policyRes, rolesRes] = await Promise.all([
        getTourChapters(),
        getTourPolicy(),
        getRoles(),
      ]);
      setBundle(chaptersRes);
      setPolicy(policyRes);
      updateLocalPolicyRef.current(policyRes);
      if (rolesRes.code === 0 && Array.isArray(rolesRes.data)) {
        setRoles(rolesRes.data);
      }
      setLoadedOnce(true);
    } catch (e: any) {
      setLoadError(e?.message || '加载操作向导配置失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const onChanged = () => { void loadAll(); };
    window.addEventListener('labflow:tour-chapters-changed', onChanged);
    return () => window.removeEventListener('labflow:tour-chapters-changed', onChanged);
  }, [loadAll]);

  const mergedChapters = useMemo(
    () => mergeTourChapters(TOUR_CHAPTERS, bundle.chapters, bundle.revision_counts, policy),
    [bundle, policy],
  );

  const rolesById = useMemo(() => new Map(roles.map(r => [r.id, r])), [roles]);

  const previewRole = useMemo(
    () => (previewRoleId ? rolesById.get(previewRoleId) || null : null),
    [previewRoleId, rolesById],
  );

  const previewSimulation = useMemo(() => {
    if (!previewRole) return null;
    const sim = simulateRoleVisibleChapters(mergedChapters, previewRole, policy.global_enabled);
    return {
      ...sim,
      visibleById: new Map(sim.visible.map(ch => [ch.id, ch])),
    };
  }, [previewRole, mergedChapters, policy.global_enabled]);

  const counts = useMemo(() => ({
    all: mergedChapters.length,
    builtin: mergedChapters.filter(c => c.isBuiltin).length,
    custom: mergedChapters.filter(c => !c.isBuiltin).length,
    disabled: mergedChapters.filter(c => !c.isEnabled).length,
  }), [mergedChapters]);

  const displayedChapters = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return mergedChapters.filter(ch => {
      if (sourceFilter === 'builtin' && !ch.isBuiltin) return false;
      if (sourceFilter === 'custom' && ch.isBuiltin) return false;
      if (sourceFilter === 'disabled' && ch.isEnabled) return false;
      if (previewSimulation && previewOnlyVisible && !previewSimulation.visibleById.has(ch.id)) return false;
      if (q) {
        const hay = `${ch.title} ${ch.desc} ${ch.tag} ${ch.id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [mergedChapters, sourceFilter, keyword, previewSimulation, previewOnlyVisible]);

  const persistPolicy = async (next: TourGlobalPolicy, okMsg: string) => {
    setSaving(true);
    try {
      const saved = await saveTourPolicy(next);
      setPolicy(saved);
      tour.updateLocalPolicy(saved);
      setSnack({ open: true, msg: okMsg, sev: 'success' });
    } catch (e: any) {
      setSnack({ open: true, msg: e?.message || '保存策略失败', sev: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const patchChapterPolicy = (chapterId: string, patch: Partial<TourGlobalPolicy['chapters'][string]>, okMsg: string) => {
    const prevEntry = policy.chapters[chapterId] || {};
    const nextEntry = { ...prevEntry, ...patch };
    const nextPolicy: TourGlobalPolicy = {
      ...policy,
      chapters: {
        ...policy.chapters,
        [chapterId]: nextEntry,
      },
    };
    void persistPolicy(nextPolicy, okMsg);
  };

  const handleToggleGlobal = (checked: boolean) => {
    void persistPolicy(
      { ...policy, global_enabled: checked },
      checked ? '已全站启用操作向导' : '已关闭普通员工的操作向导入口（管理员仍可管理试播）',
    );
  };

  const handleToggleAutoPopup = (checked: boolean) => {
    void persistPolicy(
      { ...policy, auto_popup_enabled: checked },
      checked ? '已开启新账号首次登录自动弹出引导' : '已关闭首次登录自动弹出（改为手动打开）',
    );
  };

  const handleResetAllRules = () => {
    if (!window.confirm('确定清空所有章节的启停、首次引导与指定角色覆盖规则，恢复为系统默认自动权限匹配吗？（不会删除已录制或修改的向导步骤内容）')) {
      return;
    }
    void persistPolicy({ ...policy, chapters: {} }, '已重置全部章节可见范围与开关为系统默认');
  };

  const openAudienceDialog = (ch: MergedTourChapter) => {
    setAudienceEditing({
      chapter: ch,
      mode: ch.audienceMode,
      roleIds: [...ch.allowedRoleIds],
      roleSearch: '',
    });
  };

  const saveAudienceDialog = () => {
    if (!audienceEditing) return;
    const { chapter, mode, roleIds } = audienceEditing;
    const cleanRoleIds = mode === 'roles' ? Array.from(new Set(roleIds)) : [];
    const summary = mode === 'default'
      ? '按功能权限自动匹配'
      : mode === 'all'
        ? '全员可见'
        : `仅 ${cleanRoleIds.length} 个指定角色可见`;
    setAudienceEditing(null);
    patchChapterPolicy(
      chapter.id,
      { audience_mode: mode, role_ids: cleanRoleIds },
      `已更新「${chapter.title}」可见范围：${summary}`,
    );
  };

  const handleExportOne = (ch: MergedTourChapter) => {
    const snap = chapterToExportSnapshot(ch);
    downloadTourJson(`labflow-tour-${sanitizeFilenamePart(snap.title)}.json`, buildExportBundle([snap]));
    setSnack({ open: true, msg: `已导出「${snap.title}」（${snap.steps.length} 步）`, sev: 'success' });
  };

  const handleExportAll = () => {
    const snaps = mergedChapters.map(chapterToExportSnapshot);
    downloadTourJson(`labflow-tours-all-${new Date().toISOString().slice(0, 10)}.json`, buildExportBundle(snaps));
    setSnack({ open: true, msg: `已导出全部 ${snaps.length} 章向导 JSON`, sev: 'success' });
  };

  const handleResetBuiltin = async (ch: MergedTourChapter) => {
    if (!window.confirm(`确定将内置向导「${ch.title}」的步骤内容恢复为系统默认吗？\n\n原修改版会自动备份，随时可回滚。`)) return;
    setSaving(true);
    try {
      await resetBuiltinTourChapter(ch.id);
      await loadAll();
      tour.reloadTourChapters();
      setSnack({ open: true, msg: `已恢复「${ch.title}」为系统默认步骤（原修改版已自动备份）`, sev: 'success' });
    } catch (e: any) {
      setSnack({ open: true, msg: e?.message || '恢复默认失败', sev: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCustom = async (ch: MergedTourChapter) => {
    if (!window.confirm(`确定删除自定义向导「${ch.title}」吗？\n\n删除前会自动保留历史备份记录。`)) return;
    setSaving(true);
    try {
      await deleteCustomTourChapter(ch.id);
      await loadAll();
      tour.reloadTourChapters();
      setSnack({ open: true, msg: `已删除自定义向导「${ch.title}」（已自动备份）`, sev: 'success' });
    } catch (e: any) {
      setSnack({ open: true, msg: e?.message || '删除向导失败', sev: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const renderAudienceSummary = (ch: MergedTourChapter) => {
    if (ch.audienceMode === 'all') {
      return (
        <Stack direction="row" spacing={0.5} flexWrap="wrap" alignItems="center" sx={{ gap: 0.5 }}>
          <Chip size="small" label="全员可见" color="success" variant="outlined" />
        </Stack>
      );
    }
    if (ch.audienceMode === 'roles') {
      const names = ch.allowedRoleIds
        .map(id => rolesById.get(id)?.name || `角色#${id}`);
      if (names.length === 0) {
        return <Chip size="small" label="未勾选角色（员工不可见）" color="warning" variant="outlined" />;
      }
      return (
        <Stack direction="row" spacing={0.5} flexWrap="wrap" alignItems="center" sx={{ gap: 0.5 }}>
          {names.slice(0, 3).map(name => (
            <Chip key={name} size="small" label={name} color="primary" variant="outlined" sx={{ maxWidth: 160 }} />
          ))}
          {names.length > 3 && (
            <Tooltip title={names.join('、')}>
              <Chip size="small" label={`+${names.length - 3}`} color="primary" />
            </Tooltip>
          )}
        </Stack>
      );
    }
    return (
      <Box>
        <Chip size="small" label="按权限自动" variant="outlined" />
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25 }}>
          {defaultPermSummary(ch)}
        </Typography>
      </Box>
    );
  };

  const renderPreviewBadge = (ch: MergedTourChapter) => {
    if (!previewSimulation) return null;
    const matched = previewSimulation.visibleById.get(ch.id);
    if (!matched) {
      return <Chip size="small" label="该角色不可见" color="default" variant="outlined" sx={{ opacity: 0.7 }} />;
    }
    const auto = previewSimulation.autoFlowIds.has(ch.id) && policy.auto_popup_enabled;
    return (
      <Chip
        size="small"
        label={auto ? `可见 · 首次弹出（${matched.steps.length} 步）` : `可见 · 手动打开（${matched.steps.length} 步）`}
        color={auto ? 'success' : 'info'}
        variant="outlined"
      />
    );
  };

  const renderRowActions = (ch: MergedTourChapter) => (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap', justifyContent: mobile ? 'flex-start' : 'flex-end' }}>
      <Tooltip title="立即跳转试播此向导">
        <span>
          <Button size="small" variant="text" startIcon={<PlayArrowIcon />} disabled={!ch.isEnabled} onClick={() => tour.startChapter(ch.id)}>
            试播
          </Button>
        </span>
      </Tooltip>
      <Tooltip title="进入可视化页面编辑或追加步骤（保存自动备份）">
        <Button size="small" variant="text" startIcon={<EditIcon />} onClick={() => tour.editChapter(ch.id)}>
          编辑步骤
        </Button>
      </Tooltip>
      {ch.revisionCount > 0 && (
        <Tooltip title="查看历史备份版本并一键回滚">
          <Button size="small" variant="text" color="info" startIcon={<HistoryIcon />} onClick={() => tour.openRevisions(ch.id)}>
            备份({ch.revisionCount})
          </Button>
        </Tooltip>
      )}
      <Tooltip title="导出此向导 JSON">
        <IconButton size="small" aria-label={`导出 ${ch.title}`} onClick={() => handleExportOne(ch)}>
          <DownloadIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      {ch.isBuiltin && ch.customized && (
        <Tooltip title="恢复系统默认步骤（当前修改版会自动备份）">
          <IconButton size="small" color="warning" aria-label={`恢复默认 ${ch.title}`} disabled={saving} onClick={() => void handleResetBuiltin(ch)}>
            <RestoreIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      )}
      {!ch.isBuiltin && (
        <Tooltip title="删除此自定义向导（删除前自动备份）">
          <IconButton size="small" color="error" aria-label={`删除 ${ch.title}`} disabled={saving} onClick={() => void handleDeleteCustom(ch)}>
            <DeleteOutlineIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      )}
    </Box>
  );

  if (!user?.is_admin && !user?.is_system_admin) {
    return <ManageWorkspace activeKey="tours"><Alert severity="error">仅系统管理员可访问操作向导统一管理。</Alert></ManageWorkspace>;
  }

  const dialogFilteredRoles = audienceEditing
    ? roles.filter(r => !audienceEditing.roleSearch.trim() || r.name.toLowerCase().includes(audienceEditing.roleSearch.trim().toLowerCase()))
    : [];

  return (
    <ManageWorkspace activeKey="tours">
      <Box ref={containerRef} sx={{ minWidth: 0 }}>
      <ManagePageHeader
        title="操作向导管理"
        description="统一管理全站向导开关、各章启停、指定角色可见范围、首次自动弹出，以及录制、备份和 JSON 导入导出"
        actions={
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            <Button size="small" variant="outlined" startIcon={<RefreshIcon />} disabled={loading} onClick={() => void loadAll()}>
              刷新
            </Button>
            <Button size="small" variant="outlined" startIcon={<UploadIcon />} onClick={() => tour.openImport()}>
              导入向导
            </Button>
            <Button size="small" variant="outlined" startIcon={<DownloadIcon />} onClick={handleExportAll}>
              导出全部
            </Button>
            <Button size="small" variant="contained" color="error" startIcon={<FiberManualRecordIcon sx={{ fontSize: 14 }} />} onClick={() => tour.startRecording()}>
              录制新向导
            </Button>
          </Box>
        }
      />

      {loadError && (
        <Alert severity="error" sx={{ mb: 2 }} action={<Button size="small" color="inherit" onClick={() => void loadAll()}>重试</Button>}>
          {loadError}
        </Alert>
      )}

      {/* 全局开关 + 按角色模拟视角 */}
      <Paper variant="outlined" sx={{ p: 2, mb: 2, borderRadius: '4px' }}>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr auto 1fr' }, gap: 2, alignItems: 'center' }}>
          <Stack spacing={1}>
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
              <FormControlLabel
                sx={{ m: 0 }}
                control={
                  <Switch
                    checked={policy.global_enabled}
                    disabled={saving || loading}
                    onChange={(_, checked) => handleToggleGlobal(checked)}
                  />
                }
                label={<Typography fontWeight={700} variant="body2">全站启用操作向导</Typography>}
              />
              {!policy.global_enabled && <Chip size="small" color="warning" label="已对普通员工隐藏" />}
            </Box>
            <Typography variant="caption" color="text.secondary" sx={{ pl: 0.5 }}>
              关闭后普通员工不再显示操作向导入口与欢迎弹窗；管理员仍可在此统一配置和试播。
            </Typography>

            <FormControlLabel
              sx={{ m: 0, pt: 0.5 }}
              control={
                <Switch
                  checked={policy.auto_popup_enabled}
                  disabled={saving || loading || !policy.global_enabled}
                  onChange={(_, checked) => handleToggleAutoPopup(checked)}
                />
              }
              label={<Typography fontWeight={700} variant="body2">新账号首次登录自动弹出引导</Typography>}
            />
            <Typography variant="caption" color="text.secondary" sx={{ pl: 0.5 }}>
              仅对个人账号跨设备生效一次（完成或跳过后不再弹出）；公共账号始终需手动点击打开。
            </Typography>
          </Stack>

          <Divider orientation="vertical" flexItem sx={{ display: { xs: 'none', lg: 'block' } }} />

          <Stack spacing={1.25}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
              <VisibilityOutlinedIcon fontSize="small" color="primary" />
              <Typography variant="subtitle2" fontWeight={700}>按角色模拟预览</Typography>
            </Box>
            <Typography variant="caption" color="text.secondary">
              任选系统内一个角色，立即核对该角色实际可见哪些向导、各有多少步及是否首次自动弹出。
            </Typography>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
              <FormControl size="small" sx={{ minWidth: 240, flex: '1 1 220px' }}>
                <InputLabel>选择预览角色</InputLabel>
                <Select
                  value={previewRoleId}
                  label="选择预览角色"
                  onChange={e => setPreviewRoleId(Number(e.target.value) || 0)}
                >
                  <MenuItem value={0}>全部向导（管理员视角）</MenuItem>
                  {roles.map(role => (
                    <MenuItem key={role.id} value={role.id}>
                      {role.name}（{rolePurposeText(role)}）
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
              {previewRole && (
                <>
                  <FormControlLabel
                    sx={{ m: 0 }}
                    control={<Checkbox size="small" checked={previewOnlyVisible} onChange={(_, v) => setPreviewOnlyVisible(v)} />}
                    label={<Typography variant="caption">仅看可见章</Typography>}
                  />
                  <Button size="small" color="inherit" onClick={() => { setPreviewRoleId(0); setPreviewOnlyVisible(false); }}>
                    退出预览
                  </Button>
                </>
              )}
            </Box>
          </Stack>
        </Box>

        {previewRole && previewSimulation && (
          <Alert severity="info" sx={{ mt: 1.5, py: 0.5 }}>
            正在模拟 <strong>{previewRole.name}</strong>（{rolePurposeText(previewRole)}）：
            实际可见 <strong>{previewSimulation.visible.length}</strong> / {mergedChapters.length} 章；
            {previewSimulation.isPublic
              ? '公共账号不自动弹出，需手动在向导中心打开。'
              : policy.global_enabled && policy.auto_popup_enabled
                ? `首次登录自动串联 ${previewSimulation.autoFlowIds.size} 章。`
                : '当前已关闭首次自动弹出，仅手动打开。'}
          </Alert>
        )}
      </Paper>

      {/* 筛选栏 */}
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1, flexWrap: 'wrap', mb: 1.5 }}>
        <Stack direction="row" spacing={0.75} flexWrap="wrap" sx={{ gap: 0.75 }}>
          {([
            ['all', `全部 (${counts.all})`],
            ['builtin', `系统内置 (${counts.builtin})`],
            ['custom', `自定义录制 (${counts.custom})`],
            ['disabled', `已停用 (${counts.disabled})`],
          ] as [SourceFilter, string][]).map(([key, label]) => (
            <Chip
              key={key}
              label={label}
              size="small"
              color={sourceFilter === key ? 'primary' : 'default'}
              variant={sourceFilter === key ? 'filled' : 'outlined'}
              onClick={() => setSourceFilter(key)}
            />
          ))}
        </Stack>
        <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
          <TextField
            size="small"
            placeholder="搜索向导名称或简介…"
            value={keyword}
            onChange={e => setKeyword(e.target.value)}
            sx={{ width: { xs: '100%', sm: 220 } }}
          />
          {Object.keys(policy.chapters).length > 0 && (
            <Button size="small" color="warning" variant="outlined" disabled={saving} onClick={handleResetAllRules}>
              重置可见规则
            </Button>
          )}
        </Box>
      </Box>

      {/* 章节统一管理列表 */}
      {loading && !loadedOnce ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}><CircularProgress size={28} /></Box>
      ) : displayedChapters.length === 0 ? (
        <Paper variant="outlined" sx={{ p: 4, textAlign: 'center', color: 'text.secondary' }}>
          暂无符合条件的向导章节
        </Paper>
      ) : mobile ? (
        <Stack spacing={1.25}>
          {displayedChapters.map(ch => (
            <Paper key={ch.id} variant="outlined" sx={{ p: 1.5, opacity: ch.isEnabled ? 1 : 0.72, borderRadius: '4px' }}>
              <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 1 }}>
                <Box sx={{ minWidth: 0 }}>
                  <Typography fontWeight={700} variant="subtitle2">{ch.title}</Typography>
                  <Stack direction="row" spacing={0.5} flexWrap="wrap" sx={{ mt: 0.5, gap: 0.5 }}>
                    <Chip size="small" label={ch.isBuiltin ? '系统内置' : '自定义'} variant="outlined" />
                    <Chip size="small" label={`${ch.steps.length} 步`} color="primary" variant="outlined" />
                    {ch.isBuiltin && ch.customized && <Chip size="small" label={`已修改 v${ch.revisionNo}`} color="info" variant="outlined" />}
                    {!ch.isEnabled && <Chip size="small" label="已停用" color="warning" />}
                    {renderPreviewBadge(ch)}
                  </Stack>
                </Box>
              </Box>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', my: 0.75 }}>{ch.desc}</Typography>
              <Stack direction="row" spacing={2} sx={{ mb: 1 }}>
                <FormControlLabel
                  control={<Switch size="small" checked={ch.isEnabled} disabled={saving} onChange={(_, v) => patchChapterPolicy(ch.id, { enabled: v }, v ? `已启用「${ch.title}」` : `已停用「${ch.title}」`)} />}
                  label={<Typography variant="caption">启用</Typography>}
                />
                <FormControlLabel
                  control={<Switch size="small" checked={ch.includeInAutoFlow} disabled={saving || !ch.isEnabled} onChange={(_, v) => patchChapterPolicy(ch.id, { auto_flow: v }, v ? `已将「${ch.title}」加入首次引导` : `已将「${ch.title}」移出首次引导`)} />}
                  label={<Typography variant="caption">首次引导</Typography>}
                />
              </Stack>
              <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1, flexWrap: 'wrap', mb: 1 }}>
                {renderAudienceSummary(ch)}
                <Button size="small" variant="outlined" startIcon={<GroupOutlinedIcon />} onClick={() => openAudienceDialog(ch)}>
                  设置角色
                </Button>
              </Box>
              <Divider sx={{ my: 0.75 }} />
              {renderRowActions(ch)}
            </Paper>
          ))}
        </Stack>
      ) : (
        <TableContainer component={Paper} variant="outlined" sx={{ borderRadius: '4px' }}>
          <Table size="small" sx={{ minWidth: 920 }}>
            <TableHead>
              <TableRow>
                <TableCell sx={{ width: 76 }}>启用</TableCell>
                <TableCell sx={{ width: 92 }}>首次引导</TableCell>
                <TableCell sx={{ minWidth: 260 }}>向导章节</TableCell>
                <TableCell sx={{ minWidth: 240 }}>谁能看到（可见范围）</TableCell>
                <TableCell align="right" sx={{ minWidth: 230 }}>操作</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {displayedChapters.map(ch => (
                <TableRow key={ch.id} hover sx={{ opacity: ch.isEnabled ? 1 : 0.68 }}>
                  <TableCell>
                    <Switch
                      size="small"
                      inputProps={{ 'aria-label': `启用 ${ch.title}` }}
                      checked={ch.isEnabled}
                      disabled={saving}
                      onChange={(_, v) => patchChapterPolicy(ch.id, { enabled: v }, v ? `已启用「${ch.title}」` : `已停用「${ch.title}」`)}
                    />
                  </TableCell>
                  <TableCell>
                    <Switch
                      size="small"
                      inputProps={{ 'aria-label': `首次引导 ${ch.title}` }}
                      checked={ch.includeInAutoFlow}
                      disabled={saving || !ch.isEnabled}
                      onChange={(_, v) => patchChapterPolicy(ch.id, { auto_flow: v }, v ? `已将「${ch.title}」加入首次自动引导` : `已将「${ch.title}」移出首次自动引导`)}
                    />
                  </TableCell>
                  <TableCell>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
                      <Typography variant="body2" fontWeight={700}>{ch.title}</Typography>
                      <Chip size="small" label={ch.isBuiltin ? '内置' : '自定义'} variant="outlined" sx={{ height: 20, fontSize: 11 }} />
                      <Chip size="small" label={`${ch.steps.length} 步`} color="primary" variant="outlined" sx={{ height: 20, fontSize: 11 }} />
                      {ch.isBuiltin && ch.customized && (
                        <Chip size="small" label={`已修改 v${ch.revisionNo}`} color="info" variant="outlined" sx={{ height: 20, fontSize: 11 }} />
                      )}
                      {!ch.isEnabled && <Chip size="small" label="已停用" color="warning" sx={{ height: 20, fontSize: 11 }} />}
                      {renderPreviewBadge(ch)}
                    </Box>
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25 }}>
                      {ch.desc || '按步骤高亮讲解页面操作'}
                    </Typography>
                  </TableCell>
                  <TableCell>
                    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
                      <Box sx={{ flex: '1 1 140px', minWidth: 0 }}>{renderAudienceSummary(ch)}</Box>
                      <Button size="small" variant="outlined" startIcon={<GroupOutlinedIcon />} disabled={saving} onClick={() => openAudienceDialog(ch)}>
                        设置角色
                      </Button>
                    </Box>
                  </TableCell>
                  <TableCell align="right">{renderRowActions(ch)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}

      {/* 设置谁能看到（角色选择弹窗） */}
      <Dialog open={Boolean(audienceEditing)} onClose={() => setAudienceEditing(null)} fullWidth maxWidth="sm">
        <DialogTitle sx={{ fontWeight: 700, pb: 1 }}>
          设置可见范围 · {audienceEditing?.chapter.title}
        </DialogTitle>
        <DialogContent dividers>
          {audienceEditing && (
            <Stack spacing={2}>
              <RadioGroup
                value={audienceEditing.mode}
                onChange={(_, val) => setAudienceEditing(prev => prev ? { ...prev, mode: val as TourAudienceMode } : prev)}
              >
                <FormControlLabel
                  value="default"
                  control={<Radio size="small" />}
                  label={
                    <Box>
                      <Typography variant="body2" fontWeight={600}>按功能权限自动匹配（推荐）</Typography>
                      <Typography variant="caption" color="text.secondary">
                        自动根据账号拥有的菜单/业务权限显示（当前规则：{defaultPermSummary(audienceEditing.chapter)}）
                      </Typography>
                    </Box>
                  }
                />
                <FormControlLabel
                  value="roles"
                  control={<Radio size="small" />}
                  label={
                    <Box>
                      <Typography variant="body2" fontWeight={600}>仅指定角色可见</Typography>
                      <Typography variant="caption" color="text.secondary">
                        精确勾选哪些角色可以看到本向导（未勾选的角色彻底隐藏；系统管理员在后台仍可维护）
                      </Typography>
                    </Box>
                  }
                />
                <FormControlLabel
                  value="all"
                  control={<Radio size="small" />}
                  label={
                    <Box>
                      <Typography variant="body2" fontWeight={600}>全员可见</Typography>
                      <Typography variant="caption" color="text.secondary">
                        所有已登录账号在向导中心都可看到本章节（单个步骤仍按页面权限保护）
                      </Typography>
                    </Box>
                  }
                />
              </RadioGroup>

              {audienceEditing.mode === 'roles' && (
                <Paper variant="outlined" sx={{ p: 1.5, borderRadius: '4px' }}>
                  <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1, flexWrap: 'wrap', mb: 1 }}>
                    <Typography variant="caption" fontWeight={700} color="text.secondary">
                      已选 {audienceEditing.roleIds.length} / {roles.length} 个角色
                    </Typography>
                    <Stack direction="row" spacing={0.5} flexWrap="wrap" sx={{ gap: 0.5 }}>
                      <Button size="small" onClick={() => setAudienceEditing(prev => prev ? { ...prev, roleIds: roles.map(r => r.id) } : prev)}>全选</Button>
                      <Button size="small" onClick={() => setAudienceEditing(prev => prev ? { ...prev, roleIds: roles.filter(isRdRole).map(r => r.id) } : prev)}>研发类</Button>
                      <Button size="small" onClick={() => setAudienceEditing(prev => prev ? { ...prev, roleIds: roles.filter(isAnalysisRole).map(r => r.id) } : prev)}>分析类</Button>
                      <Button size="small" onClick={() => setAudienceEditing(prev => prev ? { ...prev, roleIds: roles.filter(r => r.is_public_account || rolePurpose(r) !== 'personal').map(r => r.id) } : prev)}>公共账号</Button>
                      <Button size="small" color="inherit" onClick={() => setAudienceEditing(prev => prev ? { ...prev, roleIds: [] } : prev)}>清空</Button>
                    </Stack>
                  </Box>
                  <TextField
                    size="small"
                    fullWidth
                    placeholder="搜索角色名称…"
                    value={audienceEditing.roleSearch}
                    onChange={e => setAudienceEditing(prev => prev ? { ...prev, roleSearch: e.target.value } : prev)}
                    sx={{ mb: 1 }}
                  />
                  <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 0.5, maxHeight: 280, overflowY: 'auto' }}>
                    {dialogFilteredRoles.map(role => {
                      const checked = audienceEditing.roleIds.includes(role.id);
                      return (
                        <FormControlLabel
                          key={role.id}
                          sx={{ m: 0, px: 0.75, py: 0.25, borderRadius: '4px', '&:hover': { bgcolor: 'action.hover' } }}
                          control={
                            <Checkbox
                              size="small"
                              checked={checked}
                              onChange={(_, v) => setAudienceEditing(prev => {
                                if (!prev) return prev;
                                const nextIds = v
                                  ? Array.from(new Set([...prev.roleIds, role.id]))
                                  : prev.roleIds.filter(id => id !== role.id);
                                return { ...prev, roleIds: nextIds };
                              })}
                            />
                          }
                          label={
                            <Box sx={{ minWidth: 0 }}>
                              <Typography variant="body2" noWrap>{role.name}</Typography>
                              <Typography variant="caption" color="text.secondary">
                                {rolePurposeText(role)}{typeof role.member_count === 'number' ? ` · ${role.member_count} 人` : ''}
                              </Typography>
                            </Box>
                          }
                        />
                      );
                    })}
                  </Box>
                </Paper>
              )}
            </Stack>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 2.5, py: 1.5 }}>
          <Button color="inherit" onClick={() => setAudienceEditing(null)}>取消</Button>
          <Button variant="contained" disabled={saving} onClick={saveAudienceDialog}>保存可见范围</Button>
        </DialogActions>
      </Dialog>

      <Snackbar
        open={snack.open}
        autoHideDuration={3500}
        onClose={() => setSnack(s => ({ ...s, open: false }))}
        anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
      >
        <Alert severity={snack.sev} onClose={() => setSnack(s => ({ ...s, open: false }))}>
          {snack.msg}
        </Alert>
      </Snackbar>
      </Box>
    </ManageWorkspace>
  );
};

export default TourAdminPage;
