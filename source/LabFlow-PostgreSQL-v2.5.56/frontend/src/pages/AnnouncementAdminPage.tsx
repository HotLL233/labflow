import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormHelperText,
  IconButton,
  InputAdornment,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Snackbar,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import EditIcon from '@mui/icons-material/Edit';
import RefreshIcon from '@mui/icons-material/Refresh';
import SearchIcon from '@mui/icons-material/Search';
import VisibilityOutlinedIcon from '@mui/icons-material/VisibilityOutlined';
import { getSetting, requireApiSuccess, updateSetting } from '../api/client';
import { useUser } from '../UserContext';
import ManageWorkspace, { ManagePageHeader } from '../components/ManageWorkspace';

type Position = 'home' | 'sample_submission' | 'analysis' | 'sample_registration';
type Level = 'info' | 'warning' | 'error';
type StatusFilter = 'all' | 'enabled' | 'disabled';

interface Announcement {
  id: string;
  title: string;
  content: string;
  level: Level;
  priority: number;
  positions: Position[];
  enabled: boolean;
  updatedAt?: string;
}

const SETTING_KEY = 'home-announcements';

const POSITIONS: { value: Position; label: string }[] = [
  { value: 'home', label: '首页' },
  { value: 'sample_submission', label: '研发送样' },
  { value: 'analysis', label: '分析检测' },
  { value: 'sample_registration', label: '样品信息登记' },
];

const POSITION_LABELS: Record<string, string> = Object.fromEntries(
  POSITIONS.map(p => [p.value, p.label]),
);

const LEVEL_META: Record<Level, { label: string; optionLabel: string; color: 'info' | 'warning' | 'error'; variant: 'outlined' | 'filled' }> = {
  info: { label: '普通', optionLabel: '普通（蓝色提示）', color: 'info', variant: 'outlined' },
  warning: { label: '提醒', optionLabel: '提醒（橙色提醒）', color: 'warning', variant: 'outlined' },
  error: { label: '重要', optionLabel: '重要（红色重要）', color: 'error', variant: 'filled' },
};

const createId = () =>
  globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;

const createEmptyAnnouncement = (): Announcement => ({
  id: createId(),
  title: '',
  content: '',
  level: 'info',
  priority: 0,
  positions: ['home'],
  enabled: true,
});

function normalizeAnnouncement(raw: Partial<Announcement>, index: number): Announcement {
  const level: Level = raw.level === 'warning' || raw.level === 'error' ? raw.level : 'info';
  const rawPositions = Array.isArray(raw.positions) ? raw.positions : ['home'];
  const validPositions = rawPositions.filter((p): p is Position => p in POSITION_LABELS);
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : `legacy-${index}`,
    title: typeof raw.title === 'string' ? raw.title : '',
    content: typeof raw.content === 'string' ? raw.content : '',
    level,
    priority: typeof raw.priority === 'number' && Number.isFinite(raw.priority) ? raw.priority : Number(raw.priority) || 0,
    positions: validPositions,
    enabled: raw.enabled !== false,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined,
  };
}

function formatShortTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatFullTime(iso?: string): string {
  if (!iso) return '未记录更新时间';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', { hour12: false });
}

export default function AnnouncementAdminPage() {
  const theme = useTheme();
  const belowLg = useMediaQuery(theme.breakpoints.down('lg'));
  const { user } = useUser();

  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(0);

  const [items, setItems] = useState<Announcement[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [positionFilter, setPositionFilter] = useState<string>('all');
  const [keyword, setKeyword] = useState('');

  const [editing, setEditing] = useState<Announcement | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [previewItem, setPreviewItem] = useState<Announcement | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Announcement | null>(null);

  const [snack, setSnack] = useState<{ open: boolean; msg: string; sev: 'success' | 'error' }>({
    open: false,
    msg: '',
    sev: 'success',
  });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateWidth = () => {
      const next = Math.round(el.clientWidth);
      if (next > 0) setContainerWidth(prev => (prev === next ? prev : next));
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const useCardLayout = containerWidth > 0 ? containerWidth < 900 : belowLg;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await getSetting(SETTING_KEY);
      requireApiSuccess(r, '公告读取失败');
      const raw = r.data?.value;
      const parsed = typeof raw === 'string' ? (raw.trim() ? JSON.parse(raw) : []) : (raw ?? []);
      if (!Array.isArray(parsed)) throw new Error('公告配置格式异常');
      setItems(parsed.map((item, idx) => normalizeAnnouncement(item || {}, idx)));
      setLoadError('');
      setLoadedOnce(true);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : '公告读取失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const sortedItems = useMemo(() => {
    return [...items].sort((a, b) => {
      const pDiff = (b.priority || 0) - (a.priority || 0);
      if (pDiff !== 0) return pDiff;
      const tA = a.updatedAt ? Date.parse(a.updatedAt) || 0 : 0;
      const tB = b.updatedAt ? Date.parse(b.updatedAt) || 0 : 0;
      return tB - tA;
    });
  }, [items]);

  const counts = useMemo(() => {
    const enabled = items.filter(a => a.enabled).length;
    return {
      all: items.length,
      enabled,
      disabled: items.length - enabled,
    };
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return sortedItems.filter(a => {
      if (statusFilter === 'enabled' && !a.enabled) return false;
      if (statusFilter === 'disabled' && a.enabled) return false;
      if (positionFilter !== 'all' && !(a.positions || []).includes(positionFilter as Position)) return false;
      if (q) {
        const hay = `${a.title} ${a.content} ${(a.positions || []).map(p => POSITION_LABELS[p] || p).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [sortedItems, statusFilter, positionFilter, keyword]);

  const hasActiveFilters = statusFilter !== 'all' || positionFilter !== 'all' || keyword.trim() !== '';

  const persistList = async (nextList: Announcement[], okMsg: string) => {
    setSaving(true);
    try {
      requireApiSuccess(await updateSetting(SETTING_KEY, nextList), '公告保存失败');
      setItems(nextList);
      setSnack({ open: true, msg: okMsg, sev: 'success' });
      return true;
    } catch (error) {
      setSnack({
        open: true,
        msg: error instanceof Error ? error.message : '保存公告失败',
        sev: 'error',
      });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const openCreate = () => {
    setSubmitted(false);
    setEditing(createEmptyAnnouncement());
  };

  const openEdit = (item: Announcement) => {
    setSubmitted(false);
    setEditing({
      ...item,
      positions: [...(item.positions || [])],
    });
  };

  const closeEdit = () => {
    if (saving) return;
    setEditing(null);
    setSubmitted(false);
  };

  const handleToggleEnabled = async (item: Announcement, checked: boolean) => {
    const nextList = items.map(a => (a.id === item.id ? { ...a, enabled: checked } : a));
    await persistList(
      nextList,
      checked ? `已启用公告「${item.title || '未命名公告'}」` : `已停用公告「${item.title || '未命名公告'}」`,
    );
  };

  const handleSave = async () => {
    if (!editing) return;
    setSubmitted(true);
    const trimmedTitle = editing.title.trim();
    const trimmedContent = editing.content.trim();
    if (!trimmedTitle || !trimmedContent || editing.positions.length === 0) {
      return;
    }
    const published: Announcement = {
      ...editing,
      title: trimmedTitle,
      content: trimmedContent,
      priority: Number.isFinite(editing.priority) ? editing.priority : 0,
      updatedAt: new Date().toISOString(),
    };
    const isExisting = items.some(a => a.id === editing.id);
    const nextList = isExisting
      ? items.map(a => (a.id === editing.id ? published : a))
      : [...items, published];

    const ok = await persistList(nextList, isExisting ? '公告已更新并同步' : '已发布新公告');
    if (ok) {
      setEditing(null);
      setSubmitted(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    const nextList = items.filter(a => a.id !== target.id);
    const ok = await persistList(nextList, `已删除公告「${target.title || '未命名公告'}」`);
    if (ok) {
      setDeleteTarget(null);
      if (previewItem?.id === target.id) setPreviewItem(null);
    }
  };

  const toggleEditingPosition = (pos: Position) => {
    setEditing(prev => {
      if (!prev) return prev;
      const exists = prev.positions.includes(pos);
      const nextPositions = exists
        ? prev.positions.filter(p => p !== pos)
        : POSITIONS.map(p => p.value).filter(p => p === pos || prev.positions.includes(p));
      return { ...prev, positions: nextPositions };
    });
  };

  if (!user?.is_admin) {
    return (
      <ManageWorkspace activeKey="announcements">
        <Alert severity="error">无权访问</Alert>
      </ManageWorkspace>
    );
  }

  const isEditMode = !!(editing && items.some(a => a.id === editing.id));
  const titleError = submitted && !editing?.title.trim();
  const contentError = submitted && !editing?.content.trim();
  const positionsError = submitted && (!editing || editing.positions.length === 0);

  return (
    <ManageWorkspace activeKey="announcements">
      <Box ref={containerRef} sx={{ minWidth: 0 }}>
        <ManagePageHeader
          title="系统公告"
          description="按显示位置维护公告；保存修改后会重新向未确认用户提示"
          actions={
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
              <Button
                size="small"
                variant="outlined"
                startIcon={<RefreshIcon />}
                disabled={loading || saving}
                onClick={() => void load()}
              >
                刷新
              </Button>
              <Button
                size="small"
                variant="contained"
                startIcon={<AddIcon />}
                disabled={saving}
                onClick={openCreate}
              >
                新增公告
              </Button>
            </Box>
          }
        />

        {loadError && (
          <Alert
            severity="error"
            sx={{ mb: 2 }}
            action={
              <Button size="small" color="inherit" onClick={() => void load()}>
                重试
              </Button>
            }
          >
            {loadError} · 已保留原列表
          </Alert>
        )}

        {/* 筛选工具栏 */}
        <Box
          sx={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 1.25,
            flexWrap: 'wrap',
            mb: 1.5,
          }}
        >
          <Stack direction="row" spacing={0.75} flexWrap="wrap" sx={{ gap: 0.75 }}>
            {([
              ['all', `全部 (${counts.all})`],
              ['enabled', `已启用 (${counts.enabled})`],
              ['disabled', `已停用 (${counts.disabled})`],
            ] as [StatusFilter, string][]).map(([key, label]) => (
              <Chip
                key={key}
                size="small"
                label={label}
                color={statusFilter === key ? 'primary' : 'default'}
                variant={statusFilter === key ? 'filled' : 'outlined'}
                onClick={() => setStatusFilter(key)}
              />
            ))}
          </Stack>

          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: 1,
              flexWrap: 'wrap',
              width: { xs: '100%', sm: 'auto' },
            }}
          >
            <FormControl size="small" sx={{ minWidth: 136 }}>
              <InputLabel>显示位置</InputLabel>
              <Select
                label="显示位置"
                value={positionFilter}
                onChange={e => setPositionFilter(String(e.target.value))}
              >
                <MenuItem value="all">全部位置</MenuItem>
                {POSITIONS.map(p => (
                  <MenuItem key={p.value} value={p.value}>
                    {p.label}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>

            <TextField
              size="small"
              placeholder="搜索标题或正文..."
              value={keyword}
              onChange={e => setKeyword(e.target.value)}
              sx={{ width: { xs: '100%', sm: 210 }, flex: { xs: '1 1 180px', sm: '0 0 auto' } }}
              InputProps={{
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon fontSize="small" color="action" />
                  </InputAdornment>
                ),
                endAdornment: keyword ? (
                  <InputAdornment position="end">
                    <IconButton
                      size="small"
                      aria-label="清空搜索"
                      onClick={() => setKeyword('')}
                    >
                      <CloseIcon fontSize="small" />
                    </IconButton>
                  </InputAdornment>
                ) : null,
              }}
            />
          </Box>
        </Box>

        {/* 列表主体 */}
        {loading && !loadedOnce ? (
          <Paper variant="outlined" sx={{ py: 6, textAlign: 'center' }}>
            <CircularProgress size={24} />
            <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>
              正在读取系统公告…
            </Typography>
          </Paper>
        ) : filteredItems.length === 0 ? (
          <Paper variant="outlined" sx={{ py: 6, px: 2, textAlign: 'center' }}>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
              {hasActiveFilters ? '没有符合当前筛选条件的公告' : '暂无系统公告，点击下方按钮创建第一条公告'}
            </Typography>
            {hasActiveFilters ? (
              <Button
                size="small"
                variant="outlined"
                onClick={() => {
                  setStatusFilter('all');
                  setPositionFilter('all');
                  setKeyword('');
                }}
              >
                清空筛选条件
              </Button>
            ) : (
              <Button size="small" variant="contained" startIcon={<AddIcon />} onClick={openCreate}>
                新增公告
              </Button>
            )}
          </Paper>
        ) : useCardLayout ? (
          <Stack spacing={1.5}>
            {filteredItems.map(a => {
              const levelMeta = LEVEL_META[a.level] || LEVEL_META.info;
              return (
                <Paper
                  key={a.id}
                  variant="outlined"
                  sx={{
                    p: 2,
                    borderRadius: 1.5,
                    transition: 'border-color 0.15s ease',
                    '&:hover': { borderColor: 'text.disabled' },
                  }}
                >
                  {/* 卡片头部：标题 + 级别/优先级 + 启停开关 */}
                  <Box
                    sx={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: 1.5,
                    }}
                  >
                    <Box sx={{ minWidth: 0, flex: 1 }}>
                      <Stack
                        direction="row"
                        spacing={0.75}
                        alignItems="center"
                        flexWrap="wrap"
                        sx={{ gap: 0.75, mb: 0.5 }}
                      >
                        <Chip
                          size="small"
                          label={levelMeta.label}
                          color={levelMeta.color}
                          variant={levelMeta.variant}
                          sx={{ height: 22, fontSize: 12 }}
                        />
                        <Chip
                          size="small"
                          variant="outlined"
                          label={`优先级 ${a.priority || 0}`}
                          sx={{
                            height: 22,
                            fontSize: 12,
                            fontVariantNumeric: 'tabular-nums',
                            color: 'text.secondary',
                          }}
                        />
                        {!a.enabled && (
                          <Chip size="small" label="已停用" sx={{ height: 22, fontSize: 12 }} />
                        )}
                      </Stack>
                      <Typography
                        variant="subtitle1"
                        fontWeight={600}
                        sx={{
                          lineHeight: 1.4,
                          wordBreak: 'break-word',
                          opacity: a.enabled ? 1 : 0.65,
                        }}
                      >
                        {a.title || '未命名公告'}
                      </Typography>
                    </Box>

                    <Tooltip title={a.enabled ? '点击停用公告' : '点击启用公告'}>
                      <Switch
                        size="small"
                        checked={a.enabled}
                        disabled={saving}
                        onChange={(_, checked) => void handleToggleEnabled(a, checked)}
                        inputProps={{ 'aria-label': `${a.enabled ? '停用' : '启用'} ${a.title}` }}
                        sx={{ flexShrink: 0, mt: 0.25 }}
                      />
                    </Tooltip>
                  </Box>

                  {/* 公告正文摘要 */}
                  <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{
                      mt: 1,
                      display: '-webkit-box',
                      WebkitLineClamp: 3,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                      whiteSpace: 'pre-line',
                      wordBreak: 'break-word',
                      lineHeight: 1.6,
                      opacity: a.enabled ? 1 : 0.65,
                    }}
                  >
                    {a.content}
                  </Typography>

                  {/* 卡片底部：位置标签 + 更新时间 + 操作 */}
                  <Box
                    sx={{
                      mt: 1.5,
                      pt: 1.25,
                      borderTop: '1px solid',
                      borderColor: 'divider',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 1,
                    }}
                  >
                    <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.5, minWidth: 0 }}>
                      {(a.positions || []).length > 0 ? (
                        a.positions.map(p => (
                          <Chip
                            key={p}
                            size="small"
                            variant="outlined"
                            label={POSITION_LABELS[p] || p}
                            sx={{ height: 22, fontSize: 11.5 }}
                          />
                        ))
                      ) : (
                        <Typography variant="caption" color="text.disabled">
                          未选展示位置
                        </Typography>
                      )}
                      <Tooltip title={formatFullTime(a.updatedAt)}>
                        <Typography
                          variant="caption"
                          color="text.secondary"
                          sx={{ ml: 0.5, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}
                        >
                          更新于 {formatShortTime(a.updatedAt)}
                        </Typography>
                      </Tooltip>
                    </Box>

                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexShrink: 0 }}>
                      <Button
                        size="small"
                        variant="text"
                        startIcon={<VisibilityOutlinedIcon fontSize="small" />}
                        onClick={() => setPreviewItem(a)}
                        sx={{ minHeight: 32, px: 1 }}
                      >
                        预览
                      </Button>
                      <Button
                        size="small"
                        variant="text"
                        startIcon={<EditIcon fontSize="small" />}
                        onClick={() => openEdit(a)}
                        sx={{ minHeight: 32, px: 1 }}
                      >
                        编辑
                      </Button>
                      <Button
                        size="small"
                        variant="text"
                        color="error"
                        startIcon={<DeleteOutlineIcon fontSize="small" />}
                        disabled={saving}
                        onClick={() => setDeleteTarget(a)}
                        sx={{ minHeight: 32, px: 1 }}
                      >
                        删除
                      </Button>
                    </Box>
                  </Box>
                </Paper>
              );
            })}
          </Stack>
        ) : (
          <Paper variant="outlined" sx={{ borderRadius: 1, overflow: 'hidden' }}>
            <Table size="small" sx={{ width: '100%', tableLayout: 'fixed' }}>
              <colgroup>
                <col style={{ width: 68 }} />
                <col />
                <col style={{ width: 164 }} />
                <col style={{ width: 72 }} />
                <col style={{ width: 72 }} />
                <col style={{ width: 136 }} />
                <col style={{ width: 156 }} />
              </colgroup>
              <TableHead>
                <TableRow>
                  <TableCell align="center" sx={{ whiteSpace: 'nowrap', px: 1 }}>
                    启用
                  </TableCell>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>公告标题与摘要</TableCell>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>显示位置</TableCell>
                  <TableCell align="center" sx={{ whiteSpace: 'nowrap', px: 1 }}>
                    级别
                  </TableCell>
                  <TableCell align="center" sx={{ whiteSpace: 'nowrap', px: 1 }}>
                    <Tooltip title="数字越大，在员工端越靠前展示">
                      <span>优先级</span>
                    </Tooltip>
                  </TableCell>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>更新时间</TableCell>
                  <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                    操作
                  </TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {filteredItems.map(a => {
                  const levelMeta = LEVEL_META[a.level] || LEVEL_META.info;
                  const mutedOpacity = a.enabled ? 1 : 0.6;
                  return (
                    <TableRow key={a.id} hover>
                      <TableCell align="center" sx={{ px: 1 }}>
                        <Tooltip title={a.enabled ? '已启用，点击停用' : '已停用，点击启用'}>
                          <Switch
                            size="small"
                            checked={a.enabled}
                            disabled={saving}
                            onChange={(_, checked) => void handleToggleEnabled(a, checked)}
                            inputProps={{ 'aria-label': `${a.enabled ? '停用' : '启用'} ${a.title}` }}
                          />
                        </Tooltip>
                      </TableCell>

                      <TableCell sx={{ overflow: 'hidden', py: 1.25, opacity: mutedOpacity }}>
                        <Typography
                          variant="body2"
                          fontWeight={600}
                          noWrap
                          title={a.title || '未命名公告'}
                          sx={{ lineHeight: 1.4 }}
                        >
                          {a.title || '未命名公告'}
                        </Typography>
                        <Typography
                          variant="caption"
                          color="text.secondary"
                          sx={{
                            display: '-webkit-box',
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden',
                            wordBreak: 'break-word',
                            lineHeight: 1.45,
                            mt: 0.25,
                          }}
                        >
                          {a.content}
                        </Typography>
                      </TableCell>

                      <TableCell sx={{ py: 1.25, opacity: mutedOpacity }}>
                        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                          {(a.positions || []).length > 0 ? (
                            a.positions.map(p => (
                              <Chip
                                key={p}
                                size="small"
                                variant="outlined"
                                label={POSITION_LABELS[p] || p}
                                sx={{ height: 22, fontSize: 11.5 }}
                              />
                            ))
                          ) : (
                            <Typography variant="caption" color="text.disabled">
                              未选择
                            </Typography>
                          )}
                        </Box>
                      </TableCell>

                      <TableCell align="center" sx={{ px: 1, opacity: mutedOpacity }}>
                        <Chip
                          size="small"
                          label={levelMeta.label}
                          color={levelMeta.color}
                          variant={levelMeta.variant}
                          sx={{ height: 22, fontSize: 12 }}
                        />
                      </TableCell>

                      <TableCell align="center" sx={{ px: 1, opacity: mutedOpacity }}>
                        <Typography
                          variant="body2"
                          sx={{
                            fontVariantNumeric: 'tabular-nums',
                            fontWeight: (a.priority || 0) > 0 ? 600 : 400,
                          }}
                        >
                          {a.priority || 0}
                        </Typography>
                      </TableCell>

                      <TableCell sx={{ opacity: mutedOpacity }}>
                        <Tooltip title={formatFullTime(a.updatedAt)}>
                          <Typography
                            variant="caption"
                            color="text.secondary"
                            noWrap
                            sx={{ display: 'block', fontVariantNumeric: 'tabular-nums' }}
                          >
                            {formatShortTime(a.updatedAt)}
                          </Typography>
                        </Tooltip>
                      </TableCell>

                      <TableCell align="right" sx={{ whiteSpace: 'nowrap', px: 1.25 }}>
                        <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.25 }}>
                          <Button
                            size="small"
                            variant="text"
                            onClick={() => setPreviewItem(a)}
                            sx={{ minWidth: 0, px: 0.75, minHeight: 30 }}
                          >
                            预览
                          </Button>
                          <Button
                            size="small"
                            variant="text"
                            onClick={() => openEdit(a)}
                            sx={{ minWidth: 0, px: 0.75, minHeight: 30 }}
                          >
                            编辑
                          </Button>
                          <Button
                            size="small"
                            variant="text"
                            color="error"
                            disabled={saving}
                            onClick={() => setDeleteTarget(a)}
                            sx={{ minWidth: 0, px: 0.75, minHeight: 30 }}
                          >
                            删除
                          </Button>
                        </Box>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Paper>
        )}
      </Box>

      {/* 新增 / 编辑公告弹窗 */}
      <Dialog open={!!editing} onClose={closeEdit} fullWidth maxWidth="md">
        <DialogTitle sx={{ pb: 1 }}>
          <Typography variant="h6" component="div" fontWeight={600}>
            {isEditMode ? '编辑公告' : '新增公告'}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            保存后立即生效；更新正文或标题会重置员工的“我知道了”确认状态
          </Typography>
        </DialogTitle>

        <DialogContent dividers>
          {editing && (
            <Stack spacing={2.25} sx={{ pt: 0.5 }}>
              <TextField
                label="公告标题"
                required
                size="small"
                fullWidth
                placeholder="例如：系统升级维护通知、节假日排班安排"
                value={editing.title}
                onChange={e => setEditing(prev => (prev ? { ...prev, title: e.target.value } : prev))}
                error={titleError}
                helperText={titleError ? '请填写公告标题' : undefined}
              />

              <TextField
                label="公告正文"
                required
                size="small"
                fullWidth
                multiline
                minRows={4}
                maxRows={10}
                placeholder="输入公告详细内容，支持分段换行"
                value={editing.content}
                onChange={e => setEditing(prev => (prev ? { ...prev, content: e.target.value } : prev))}
                error={contentError}
                helperText={
                  contentError
                    ? '请填写公告正文内容'
                    : `当前 ${editing.content.length} 字，换行将在弹窗中完整保留`
                }
              />

              {/* 级别 + 优先级：等宽两列 */}
              <Box
                sx={{
                  display: 'grid',
                  gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' },
                  gap: 2,
                  alignItems: 'start',
                }}
              >
                <FormControl fullWidth size="small">
                  <InputLabel>公告级别</InputLabel>
                  <Select
                    label="公告级别"
                    value={editing.level}
                    onChange={e =>
                      setEditing(prev => (prev ? { ...prev, level: e.target.value as Level } : prev))
                    }
                  >
                    {(['info', 'warning', 'error'] as Level[]).map(lv => (
                      <MenuItem key={lv} value={lv}>
                        {LEVEL_META[lv].optionLabel}
                      </MenuItem>
                    ))}
                  </Select>
                  <FormHelperText>决定提示框的配色与提醒强度</FormHelperText>
                </FormControl>

                <TextField
                  label="显示优先级"
                  type="number"
                  size="small"
                  fullWidth
                  value={editing.priority}
                  onChange={e =>
                    setEditing(prev =>
                      prev ? { ...prev, priority: Number(e.target.value) || 0 } : prev,
                    )
                  }
                  helperText="数字越大，员工端越靠前展示（默认 0）"
                />
              </Box>

              {/* 显示位置：左对齐可点选标签组 */}
              <Box>
                <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', mb: 1 }}>
                  <Typography
                    variant="body2"
                    fontWeight={600}
                    color={positionsError ? 'error' : 'text.primary'}
                  >
                    显示位置 *
                  </Typography>
                  <Typography variant="caption" color={positionsError ? 'error' : 'text.secondary'}>
                    {positionsError ? '请至少选择一个显示位置' : `已选 ${editing.positions.length} / ${POSITIONS.length} 个入口`}
                  </Typography>
                </Box>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                  {POSITIONS.map(p => {
                    const selected = editing.positions.includes(p.value);
                    return (
                      <Chip
                        key={p.value}
                        label={p.label}
                        icon={selected ? <CheckIcon sx={{ fontSize: 16 }} /> : undefined}
                        color={selected ? 'primary' : 'default'}
                        variant={selected ? 'filled' : 'outlined'}
                        onClick={() => toggleEditingPosition(p.value)}
                        sx={{
                          height: 32,
                          px: 0.5,
                          fontWeight: selected ? 600 : 400,
                        }}
                      />
                    );
                  })}
                </Box>
              </Box>

              {/* 启用状态：完整左对齐独立行 */}
              <Box
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 2,
                  px: 1.5,
                  py: 1,
                  borderRadius: 1,
                  border: '1px solid',
                  borderColor: 'divider',
                  bgcolor: 'action.hover',
                }}
              >
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="body2" fontWeight={600}>
                    启用此公告
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    关闭后仅保留在管理列表中，暂不向员工端展示
                  </Typography>
                </Box>
                <Switch
                  checked={editing.enabled}
                  onChange={(_, checked) =>
                    setEditing(prev => (prev ? { ...prev, enabled: checked } : prev))
                  }
                  inputProps={{ 'aria-label': '启用此公告' }}
                />
              </Box>

              {/* 实时员工端预览 */}
              <Box
                sx={{
                  p: 1.5,
                  borderRadius: 1,
                  border: '1px dashed',
                  borderColor: 'divider',
                  bgcolor: 'background.default',
                }}
              >
                <Box
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 1,
                    mb: 1,
                  }}
                >
                  <Typography variant="caption" fontWeight={600} color="text.secondary">
                    员工端弹窗效果预览
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {editing.positions.length > 0
                      ? `展示位置：${editing.positions.map(p => POSITION_LABELS[p] || p).join('、')}`
                      : '尚未选择展示位置'}
                  </Typography>
                </Box>
                <Alert severity={editing.level} sx={{ alignItems: 'flex-start' }}>
                  <Typography variant="subtitle2" fontWeight={600} sx={{ mb: 0.25 }}>
                    {editing.title.trim() || '公告标题预览'}
                  </Typography>
                  <Typography
                    variant="body2"
                    sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
                  >
                    {editing.content.trim() || '在这里实时预览公告正文内容…'}
                  </Typography>
                </Alert>
              </Box>
            </Stack>
          )}
        </DialogContent>

        <DialogActions sx={{ px: 3, py: 1.5 }}>
          <Button onClick={closeEdit} disabled={saving}>
            取消
          </Button>
          <Button variant="contained" onClick={() => void handleSave()} disabled={saving}>
            {saving ? '保存中…' : isEditMode ? '保存修改' : '发布公告'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* 员工端效果预览弹窗 */}
      <Dialog open={!!previewItem} onClose={() => setPreviewItem(null)} maxWidth="sm" fullWidth>
        {previewItem && (
          <>
            <DialogTitle sx={{ pb: 1 }}>
              <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" sx={{ mb: 0.5 }}>
                <Chip
                  size="small"
                  label={(LEVEL_META[previewItem.level] || LEVEL_META.info).label}
                  color={(LEVEL_META[previewItem.level] || LEVEL_META.info).color}
                  variant={(LEVEL_META[previewItem.level] || LEVEL_META.info).variant}
                  sx={{ height: 22, fontSize: 12 }}
                />
                <Chip
                  size="small"
                  variant="outlined"
                  label={previewItem.enabled ? '已启用' : '已停用'}
                  color={previewItem.enabled ? 'success' : 'default'}
                  sx={{ height: 22, fontSize: 12 }}
                />
                <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                  优先级 {previewItem.priority || 0} · 更新于 {formatShortTime(previewItem.updatedAt)}
                </Typography>
              </Stack>
              <Typography variant="h6" component="div" fontWeight={600} sx={{ wordBreak: 'break-word' }}>
                {previewItem.title || '未命名公告'}
              </Typography>
            </DialogTitle>
            <DialogContent dividers>
              <Stack spacing={2}>
                <Box>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.75 }}>
                    弹窗提醒效果（首次进入页面时弹出）
                  </Typography>
                  <Alert
                    severity={previewItem.level || 'info'}
                    sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
                  >
                    {previewItem.content}
                  </Alert>
                </Box>

                <Box>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.75 }}>
                    入口公告栏效果（显示位置：{(previewItem.positions || []).map(p => POSITION_LABELS[p] || p).join('、') || '未选择'}）
                  </Typography>
                  <Alert
                    severity={previewItem.level || 'info'}
                    sx={{ wordBreak: 'break-word' }}
                  >
                    <strong>{previewItem.title}</strong>
                    {previewItem.content ? `：${previewItem.content}` : ''}
                  </Alert>
                </Box>
              </Stack>
            </DialogContent>
            <DialogActions sx={{ px: 3, py: 1.5 }}>
              <Button
                onClick={() => {
                  const target = previewItem;
                  setPreviewItem(null);
                  openEdit(target);
                }}
              >
                编辑此公告
              </Button>
              <Button variant="contained" onClick={() => setPreviewItem(null)}>
                关闭
              </Button>
            </DialogActions>
          </>
        )}
      </Dialog>

      {/* 删除确认弹窗 */}
      <Dialog
        open={!!deleteTarget}
        onClose={() => !saving && setDeleteTarget(null)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>确认删除公告</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary">
            确定删除公告「<strong>{deleteTarget?.title || '未命名公告'}</strong>」吗？删除后将立即从员工端移除且无法撤销。
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 1.5 }}>
          <Button onClick={() => setDeleteTarget(null)} disabled={saving}>
            取消
          </Button>
          <Button
            variant="contained"
            color="error"
            disabled={saving}
            onClick={() => void handleConfirmDelete()}
          >
            {saving ? '删除中…' : '确认删除'}
          </Button>
        </DialogActions>
      </Dialog>

      <Snackbar
        open={snack.open}
        autoHideDuration={3200}
        onClose={() => setSnack(s => ({ ...s, open: false }))}
        anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
      >
        <Alert
          severity={snack.sev}
          variant="filled"
          onClose={() => setSnack(s => ({ ...s, open: false }))}
        >
          {snack.msg}
        </Alert>
      </Snackbar>
    </ManageWorkspace>
  );
}
