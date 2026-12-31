import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  MenuItem,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TablePagination,
  TableRow,
  TextField,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { applyHistoricalHighItems, previewHistoricalHighItems, requireApiSuccess } from '../api/client';
import type { HighItemSyncPreview, HighItemSyncRow, HighItemSyncTarget } from '../types';

const PAGE_SIZES = [20, 50, 100, 200, 500];
const PREPARE_PAGE_SIZE = 500;
const APPLY_BATCH_SIZE = 100;

type HighItemSelection = HighItemSyncRow & { token: string; expiresAt: string };

const rowKey = (row: Pick<HighItemSyncTarget, 'origin' | 'id'>) => `${row.origin}:${row.id}`;
const originLabel = (origin: HighItemSyncRow['origin']) =>
  origin === 'work_record' ? '分析检测' : origin === 'rd_work_record' ? '研发送样' : '子步骤检测';
const originColor = (origin: HighItemSyncRow['origin']) =>
  origin === 'work_record' ? 'primary' : origin === 'rd_work_record' ? 'secondary' : 'info';
const displayHighItem = (value: string) => (value.trim() ? value : '（空）');

const syncBatches = (rows: HighItemSelection[]) => {
  const groups = new Map<string, HighItemSelection[]>();
  for (const row of rows) {
    const group = groups.get(row.token) ?? [];
    group.push(row);
    groups.set(row.token, group);
  }
  const batches: HighItemSelection[][] = [];
  for (const group of groups.values()) {
    for (let offset = 0; offset < group.length; offset += APPLY_BATCH_SIZE) {
      batches.push(group.slice(offset, offset + APPLY_BATCH_SIZE));
    }
  }
  return batches;
};

const expiredSelection = (rows: HighItemSelection[]) =>
  rows.some((row) => !Number.isFinite(Date.parse(row.expiresAt)) || Date.parse(row.expiresAt) <= Date.now());

export default function HighItemSyncPanel() {
  const theme = useTheme();
  const mobile = useMediaQuery(theme.breakpoints.down('sm'));
  const [filters, setFilters] = useState({ module: 'all' as 'all' | 'work' | 'rd' | 'step', start: '', end: '', keyword: '' });
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const [preview, setPreview] = useState<HighItemSyncPreview | null>(null);
  const [selected, setSelected] = useState<HighItemSelection[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [needsPreview, setNeedsPreview] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [prepareProgress, setPrepareProgress] = useState<{ loaded: number; total: number } | null>(null);
  const [applyProgress, setApplyProgress] = useState<{ batch: number; batches: number; completed: number; total: number } | null>(null);

  const mounted = useRef(true);
  const request = useRef(0);
  const previewRequest = useRef<number | null>(null);
  const applying = useRef(false);
  const preparing = useRef(false);
  const invalidated = useRef(false);
  const confirmation = useRef<HighItemSelection[] | null>(null);
  const controller = useRef<AbortController | null>(null);

  const selectedKeys = useMemo(() => new Set(selected.map(rowKey)), [selected]);
  const batches = useMemo(() => syncBatches(selected), [selected]);
  const allSelected = Boolean(preview?.total) && selected.length === preview?.total;
  const selectedWorkCount = useMemo(() => selected.filter((r) => r.origin === 'work_record').length, [selected]);
  const selectedRdCount = useMemo(() => selected.filter((r) => r.origin === 'rd_work_record').length, [selected]);
  const selectedStepCount = useMemo(() => selected.filter((r) => r.origin === 'step_detection').length, [selected]);

  const rangeError = useMemo(() => {
    if (filters.start && filters.end && filters.start > filters.end) {
      return '开始日期不能晚于结束日期';
    }
    return '';
  }, [filters.start, filters.end]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current++;
      previewRequest.current = null;
      confirmation.current = null;
      controller.current?.abort();
    };
  }, []);

  const changeFilters = (patch: Partial<typeof filters>) => {
    if (applying.current) return;
    request.current++;
    previewRequest.current = null;
    confirmation.current = null;
    controller.current?.abort();
    preparing.current = false;
    invalidated.current = false;
    setFilters((current) => ({ ...current, ...patch }));
    setPage(0);
    setPreview(null);
    setSelected([]);
    setConfirmOpen(false);
    setReason('');
    setNeedsPreview(false);
    setError('');
    setSuccess('');
    setLoading(false);
    setPrepareProgress(null);
    setApplyProgress(null);
  };

  const loadPreview = async (nextPage = page, resetSelection = false, nextSize = pageSize) => {
    if (applying.current || (invalidated.current && !resetSelection)) return;
    if (rangeError) {
      setError(rangeError);
      return;
    }
    const sequence = ++request.current;
    previewRequest.current = null;
    confirmation.current = null;
    preparing.current = false;
    controller.current?.abort();
    const currentController = new AbortController();
    controller.current = currentController;
    const fresh = () => mounted.current && sequence === request.current && !currentController.signal.aborted;

    setLoading(true);
    setPreview(null);
    setPrepareProgress(null);
    setConfirmOpen(false);
    setReason('');
    setError('');
    setPage(nextPage);
    if (resetSelection) {
      setSelected([]);
      setNeedsPreview(false);
      invalidated.current = false;
      setApplyProgress(null);
    }

    try {
      const result = requireApiSuccess(
        await previewHistoricalHighItems(
          {
            module: filters.module,
            start: filters.start || undefined,
            end: filters.end || undefined,
            keyword: filters.keyword.trim() || undefined,
            page: nextPage + 1,
            page_size: nextSize,
          },
          currentController.signal,
        ),
        '历史高项预览失败',
      );
      if (!fresh()) return;
      if (!result) throw new Error('历史高项预览返回为空，请重试');
      if (nextPage > 0 && nextPage * nextSize >= result.total) {
        await loadPreview(Math.max(0, Math.ceil(result.total / nextSize) - 1), resetSelection, nextSize);
        return;
      }
      previewRequest.current = sequence;
      setPreview(result);
    } catch (failure) {
      if (fresh()) setError(failure instanceof Error ? failure.message : '历史高项预览失败，请重试');
    } finally {
      if (fresh()) setLoading(false);
    }
  };

  const changePageSize = (size: number) => {
    if (applying.current || !PAGE_SIZES.includes(size)) return;
    setPageSize(size);
    void loadPreview(0, true, size);
  };

  const cancelPreparation = () => {
    if (!preparing.current) return;
    request.current++;
    controller.current?.abort();
    preparing.current = false;
    previewRequest.current = preview ? request.current : null;
    setPrepareProgress(null);
  };

  const selectAllResults = async () => {
    if (applying.current || preparing.current || loading || invalidated.current || !preview || previewRequest.current !== request.current) return;
    confirmation.current = null;
    setConfirmOpen(false);
    setReason('');
    setError('');
    if (allSelected) {
      setSelected([]);
      return;
    }
    const sequence = ++request.current;
    previewRequest.current = null;
    preparing.current = true;
    controller.current?.abort();
    const currentController = new AbortController();
    controller.current = currentController;
    const fresh = () => mounted.current && sequence === request.current && !currentController.signal.aborted;
    setPrepareProgress({ loaded: 0, total: preview.total });

    try {
      const prepared: HighItemSelection[] = [];
      const seen = new Set<string>();
      let total: number | null = null;
      for (let nextPage = 1; total === null || prepared.length < total; nextPage++) {
        const result = requireApiSuccess(
          await previewHistoricalHighItems(
            {
              module: filters.module,
              start: filters.start || undefined,
              end: filters.end || undefined,
              keyword: filters.keyword.trim() || undefined,
              page: nextPage,
              page_size: PREPARE_PAGE_SIZE,
            },
            currentController.signal,
          ),
          '全选历史高项失败',
        );
        if (!fresh()) return;
        if (!result) throw new Error('全选预览返回为空，请重试');
        if (total === null) total = result.total;
        if (result.total !== total) {
          throw new Error('数据在全选过程中发生变化，请重新预览');
        }
        if (result.rows.length === 0) break;
        for (const row of result.rows) {
          const key = rowKey(row);
          if (seen.has(key)) throw new Error('分页数据发生变化，请重新预览');
          seen.add(key);
          prepared.push({ ...row, token: result.confirmation_token, expiresAt: result.expires_at });
        }
        setPrepareProgress({ loaded: prepared.length, total: total ?? prepared.length });
      }
      if (!fresh()) return;
      previewRequest.current = sequence;
      setSelected(prepared);
    } catch (failure) {
      if (fresh()) {
        invalidated.current = true;
        setError(failure instanceof Error ? failure.message : '全选失败，请重新预览');
      }
    } finally {
      if (fresh()) {
        preparing.current = false;
        setPrepareProgress(null);
      }
    }
  };

  const toggleRow = (row: HighItemSyncRow) => {
    if (!preview || applying.current || preparing.current) return;
    const key = rowKey(row);
    setSelected((current) => {
      if (current.some((item) => rowKey(item) === key)) {
        return current.filter((item) => rowKey(item) !== key);
      }
      return [...current, { ...row, token: preview.confirmation_token, expiresAt: preview.expires_at }];
    });
  };

  const toggleCurrentPage = () => {
    if (!preview || applying.current || preparing.current) return;
    const pageKeys = new Set(preview.rows.map(rowKey));
    const pageAllSelected = preview.rows.length > 0 && preview.rows.every((row) => selectedKeys.has(rowKey(row)));
    setSelected((current) => {
      if (pageAllSelected) {
        return current.filter((item) => !pageKeys.has(rowKey(item)));
      }
      const existing = new Set(current.map(rowKey));
      const added = preview.rows
        .filter((row) => !existing.has(rowKey(row)))
        .map((row) => ({ ...row, token: preview.confirmation_token, expiresAt: preview.expires_at }));
      return [...current, ...added];
    });
  };

  const openConfirm = () => {
    if (!selected.length || applying.current || preparing.current) return;
    if (expiredSelection(selected)) {
      invalidated.current = true;
      setNeedsPreview(true);
      setError('预览确认已过期，请重新预览后再同步');
      return;
    }
    confirmation.current = selected;
    setError('');
    setConfirmOpen(true);
  };

  const submitSync = async () => {
    const targets = confirmation.current;
    if (!targets?.length || applying.current) return;
    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      setError('请填写同步原因');
      return;
    }
    if (expiredSelection(targets)) {
      invalidated.current = true;
      setNeedsPreview(true);
      setConfirmOpen(false);
      setError('预览确认已过期，请重新预览后再同步');
      return;
    }

    applying.current = true;
    setSaving(true);
    setError('');
    setSuccess('');
    const chunkList = syncBatches(targets);
    let completed = 0;
    let totalWork = 0;
    let totalRd = 0;
    let totalStep = 0;
    setApplyProgress({ batch: 0, batches: chunkList.length, completed: 0, total: targets.length });

    try {
      for (let idx = 0; idx < chunkList.length; idx++) {
        const batch = chunkList[idx];
        const result = requireApiSuccess(
          await applyHistoricalHighItems({
            confirmation_token: batch[0].token,
            items: batch.map((row) => ({ origin: row.origin, id: row.id })),
            reason: trimmedReason,
          }),
          '历史高项同步失败',
        );
        if (!mounted.current) return;
        completed += result?.updated_count ?? batch.length;
        totalWork += result?.work_updated ?? 0;
        totalRd += result?.rd_updated ?? 0;
        totalStep += result?.step_updated ?? 0;
        setApplyProgress({ batch: idx + 1, batches: chunkList.length, completed, total: targets.length });
      }
      setConfirmOpen(false);
      setReason('');
      setSelected([]);
      confirmation.current = null;
      setSuccess(`已同步 ${completed} 条历史记录的高项名称（分析检测 ${totalWork} 条，研发送样 ${totalRd} 条，子步骤检测 ${totalStep} 条）`);
      await loadPreview(0, true, pageSize);
    } catch (failure) {
      if (mounted.current) {
        invalidated.current = true;
        setNeedsPreview(true);
        setConfirmOpen(false);
        setError(failure instanceof Error ? failure.message : '历史高项同步失败，请重新预览');
      }
    } finally {
      if (mounted.current) {
        applying.current = false;
        setSaving(false);
        setApplyProgress(null);
      }
    }
  };

  const pageAllSelected = Boolean(preview?.rows.length) && preview!.rows.every((row) => selectedKeys.has(rowKey(row)));
  const pageSomeSelected = Boolean(preview?.rows.length) && preview!.rows.some((row) => selectedKeys.has(rowKey(row))) && !pageAllSelected;

  return (
    <Paper variant="outlined" sx={{ p: 2, mt: 2 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ sm: 'center' }} spacing={1} sx={{ mb: 1.5 }}>
        <Box>
          <Typography fontWeight={800}>历史高项名称同步</Typography>
          <Typography variant="body2" color="text.secondary">
            主数据中修改项目“关联高项”后，可在此预览分析检测、研发送样与子步骤检测历史记录中的高项快照差异，并按批次同步为最新值。
          </Typography>
        </Box>
      </Stack>

      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.25} alignItems={{ md: 'center' }} sx={{ mb: 1.5 }}>
        <TextField
          select
          size="small"
          label="记录类型"
          value={filters.module}
          onChange={(e) => changeFilters({ module: e.target.value as 'all' | 'work' | 'rd' | 'step' })}
          sx={{ minWidth: 140 }}
        >
          <MenuItem value="all">全部记录</MenuItem>
          <MenuItem value="work">分析检测</MenuItem>
          <MenuItem value="rd">研发送样</MenuItem>
          <MenuItem value="step">子步骤检测</MenuItem>
        </TextField>
        <TextField
          size="small"
          type="date"
          label="开始日期（可选）"
          InputLabelProps={{ shrink: true }}
          value={filters.start}
          onChange={(e) => changeFilters({ start: e.target.value })}
        />
        <TextField
          size="small"
          type="date"
          label="结束日期（可选）"
          InputLabelProps={{ shrink: true }}
          value={filters.end}
          onChange={(e) => changeFilters({ end: e.target.value })}
        />
        <TextField
          size="small"
          label="关键词（项目 / 高项 / 业务编号 / 人员）"
          value={filters.keyword}
          onChange={(e) => changeFilters({ keyword: e.target.value })}
          onKeyDown={(e) => { if (e.key === 'Enter') void loadPreview(0, true); }}
          sx={{ flex: 1, minWidth: 220 }}
        />
        <Button variant="contained" onClick={() => void loadPreview(0, true)} disabled={loading || saving || Boolean(rangeError)}>
          预览差异
        </Button>
      </Stack>

      {rangeError && <Alert severity="warning" sx={{ mb: 1.5 }}>{rangeError}</Alert>}
      {error && <Alert severity="error" sx={{ mb: 1.5 }} onClose={() => setError('')}>{error}</Alert>}
      {success && <Alert severity="success" sx={{ mb: 1.5 }} onClose={() => setSuccess('')}>{success}</Alert>}
      {needsPreview && <Alert severity="warning" sx={{ mb: 1.5 }}>当前列表状态已失效，请重新点击“预览差异”。</Alert>}
      {loading && <LinearProgress sx={{ mb: 1.5 }} />}
      {prepareProgress && (
        <Box sx={{ mb: 1.5 }}>
          <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 0.5 }}>
            <Typography variant="caption" color="text.secondary">
              正在准备全选预览：{prepareProgress.loaded} / {prepareProgress.total}
            </Typography>
            <Button size="small" color="inherit" onClick={cancelPreparation}>取消</Button>
          </Stack>
          <LinearProgress variant="determinate" value={prepareProgress.total ? (prepareProgress.loaded / prepareProgress.total) * 100 : 0} />
        </Box>
      )}
      {applyProgress && (
        <Box sx={{ mb: 1.5 }}>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
            正在同步第 {applyProgress.batch}/{applyProgress.batches} 批（已完成 {applyProgress.completed}/{applyProgress.total} 条）
          </Typography>
          <LinearProgress variant="determinate" value={applyProgress.total ? (applyProgress.completed / applyProgress.total) * 100 : 0} />
        </Box>
      )}

      {preview && (
        <>
          <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ sm: 'center' }} spacing={1} sx={{ mb: 1 }}>
            <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap alignItems="center">
              <Chip size="small" label={`待同步共 ${preview.total} 条`} color={preview.total > 0 ? 'warning' : 'default'} />
              <Chip size="small" label={`分析检测 ${preview.work_count} 条`} variant="outlined" />
              <Chip size="small" label={`研发送样 ${preview.rd_count} 条`} variant="outlined" />
              <Chip size="small" label={`子步骤检测 ${preview.step_count} 条`} variant="outlined" />
              {selected.length > 0 && <Chip size="small" color="primary" label={`已选 ${selected.length} 条（${batches.length} 批）`} />}
            </Stack>
            <Stack direction="row" spacing={1}>
              <Button size="small" variant="outlined" onClick={() => void selectAllResults()} disabled={loading || saving || preview.total === 0}>
                {allSelected ? '取消全选' : `全选全部 (${preview.total})`}
              </Button>
              <Button size="small" variant="contained" color="warning" onClick={openConfirm} disabled={selected.length === 0 || saving || Boolean(prepareProgress)}>
                同步所选 ({selected.length})
              </Button>
            </Stack>
          </Stack>

          {preview.total === 0 ? (
            <Alert severity="info">当前筛选范围内没有需要同步高项名称的历史记录。</Alert>
          ) : (
            <>
              <Box sx={{ overflowX: 'auto' }}>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell padding="checkbox">
                        <Checkbox checked={pageAllSelected} indeterminate={pageSomeSelected} onChange={toggleCurrentPage} disabled={saving || Boolean(prepareProgress)} />
                      </TableCell>
                      <TableCell>类型</TableCell>
                      <TableCell>业务编号</TableCell>
                      <TableCell>日期</TableCell>
                      <TableCell>人员</TableCell>
                      <TableCell>项目</TableCell>
                      <TableCell>实验室</TableCell>
                      <TableCell>历史高项</TableCell>
                      <TableCell>主数据新高项</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {preview.rows.map((row) => {
                      const checked = selectedKeys.has(rowKey(row));
                      return (
                        <TableRow key={rowKey(row)} hover selected={checked}>
                          <TableCell padding="checkbox">
                            <Checkbox checked={checked} onChange={() => toggleRow(row)} disabled={saving || Boolean(prepareProgress)} />
                          </TableCell>
                          <TableCell>
                            <Chip size="small" label={originLabel(row.origin)} color={originColor(row.origin)} variant="outlined" />
                          </TableCell>
                          <TableCell>{row.business_no || '-'}</TableCell>
                          <TableCell>{row.recorded_at}</TableCell>
                          <TableCell>{row.user_name || '-'}</TableCell>
                          <TableCell>{row.project_name || '-'}</TableCell>
                          <TableCell>{row.lab_name || '-'}</TableCell>
                          <TableCell>
                            <Typography variant="body2" color="text.secondary">{displayHighItem(row.current_high_item)}</Typography>
                          </TableCell>
                          <TableCell>
                            <Typography variant="body2" fontWeight={700} color="primary.main">{displayHighItem(row.target_high_item)}</Typography>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </Box>
              <TablePagination
                component="div"
                count={preview.total}
                page={page}
                onPageChange={(_, nextPage) => void loadPreview(nextPage, false, pageSize)}
                rowsPerPage={pageSize}
                onRowsPerPageChange={(e) => changePageSize(Number(e.target.value))}
                rowsPerPageOptions={PAGE_SIZES}
                labelRowsPerPage="每页"
              />
            </>
          )}
        </>
      )}

      <Dialog open={confirmOpen} onClose={() => !saving && setConfirmOpen(false)} fullScreen={mobile} fullWidth maxWidth="sm">
        <DialogTitle>确认同步历史高项名称</DialogTitle>
        <DialogContent dividers>
          <Alert severity="warning" sx={{ mb: 2 }}>
            即将把选中的 {selected.length} 条历史记录（分析检测 {selectedWorkCount} 条，研发送样 {selectedRdCount} 条，子步骤检测 {selectedStepCount} 条）的高项快照同步为各自项目主数据的最新高项名称，操作将写入审计日志。
          </Alert>
          <TextField
            label="同步原因（必填）"
            fullWidth
            multiline
            minRows={2}
            maxRows={4}
            placeholder="例如：主数据高项名称由“旧高项”调整为“新高项”，同步历史统计口径"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            disabled={saving}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmOpen(false)} disabled={saving}>取消</Button>
          <Button variant="contained" color="warning" onClick={() => void submitSync()} disabled={saving || !reason.trim()}>
            {saving ? '同步中...' : '确认同步'}
          </Button>
        </DialogActions>
      </Dialog>
    </Paper>
  );
}
