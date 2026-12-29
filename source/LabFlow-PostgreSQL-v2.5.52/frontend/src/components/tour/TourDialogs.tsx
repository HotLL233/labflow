import React, { useEffect, useState } from 'react';
import {
  Alert, Box, Button, Checkbox, Chip, Dialog, DialogActions, DialogContent, DialogTitle,
  Divider, FormControlLabel, IconButton, Paper, Stack, Tooltip, Typography, useMediaQuery, useTheme,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutline';
import DownloadIcon from '@mui/icons-material/Download';
import EditIcon from '@mui/icons-material/Edit';
import HistoryIcon from '@mui/icons-material/History';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';
import RestoreIcon from '@mui/icons-material/Restore';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import SettingsIcon from '@mui/icons-material/Settings';
import UploadIcon from '@mui/icons-material/Upload';
import type { MergedTourChapter } from './types';
import type { ImportedTourChapter } from './tourTransfer';

export const WelcomeTourDialog: React.FC<{
  open: boolean;
  userName: string;
  chapters: MergedTourChapter[];
  defaultIds: string[];
  onStart: () => void;
  onSkip: () => void;
}> = ({ open, userName, chapters, defaultIds, onStart, onSkip }) => {
  const recSet = new Set(defaultIds);
  const enabledChapters = chapters.filter(ch => ch.isEnabled);
  return (
    <Dialog open={open} onClose={onSkip} maxWidth="sm" fullWidth PaperProps={{ sx: { borderRadius: '8px' } }} data-tour-ui="welcome-dialog">
      <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', pb: 1 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Chip label="首次使用" color="primary" size="small" />
          <Typography variant="h6" fontWeight={700}>欢迎使用操作向导</Typography>
        </Box>
        <IconButton size="small" onClick={onSkip} aria-label="跳过并关闭">
          <CloseIcon fontSize="small" />
        </IconButton>
      </DialogTitle>
      <DialogContent dividers>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
          你好，{userName}。向导会带你直接进入<strong>系统真实页面与录入表单</strong>，逐格讲解必填项、联动选项和操作按钮（高亮框内可直接体验）。
        </Typography>
        <Box sx={{ display: 'grid', gap: 1, maxHeight: 300, overflowY: 'auto', pr: 0.5 }}>
          {enabledChapters.map(ch => (
            <Paper key={ch.id} variant="outlined" sx={{ px: 1.5, py: 1, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0, flexWrap: 'wrap' }}>
                <Typography variant="body2" fontWeight={700} noWrap>{ch.title}</Typography>
                <Chip label={ch.tag} size="small" variant="outlined" />
                {!ch.isBuiltin && <Chip label="自定义" size="small" color="secondary" variant="outlined" />}
                {recSet.has(ch.id) && <Chip label="推荐" size="small" color="success" variant="outlined" />}
              </Box>
              <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>{ch.steps.length} 步</Typography>
            </Paper>
          ))}
        </Box>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1.5 }}>
          完成或跳过后状态将同步至服务器，换任何设备登录都不会再自动弹出；后续可随时点击右上角头像 →「操作向导」重新打开。
        </Typography>
      </DialogContent>
      <DialogActions sx={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 1, px: { xs: 1.5, sm: 2.5 }, py: 1.5 }}>
        <Button color="inherit" onClick={onSkip}>直接跳过，不再弹出</Button>
        <Button variant="contained" onClick={onStart}>开始逐项引导 →</Button>
      </DialogActions>
    </Dialog>
  );
};

interface TourCenterDialogProps {
  open: boolean;
  chapters: MergedTourChapter[];
  completedIds: Set<string>;
  isPublic: boolean;
  isAdmin: boolean;
  loading?: boolean;
  onSelectChapter: (chapterId: string) => void;
  onCreateCustom: () => void;
  onOpenManage?: () => void;
  onImportClick: () => void;
  onExportAll: () => void;
  onExportChapter: (chapter: MergedTourChapter) => void;
  onEditChapter: (chapter: MergedTourChapter) => void;
  onOpenRevisions: (chapter: MergedTourChapter) => void;
  onResetBuiltin: (chapter: MergedTourChapter) => void;
  onDeleteCustom: (chapter: MergedTourChapter) => void;
  onClose: () => void;
}

export const TourCenterDialog: React.FC<TourCenterDialogProps> = ({
  open,
  chapters,
  completedIds,
  isPublic,
  isAdmin,
  onSelectChapter,
  onCreateCustom,
  onOpenManage,
  onImportClick,
  onExportAll,
  onExportChapter,
  onEditChapter,
  onOpenRevisions,
  onResetBuiltin,
  onDeleteCustom,
  onClose,
}) => {
  const theme = useTheme();
  const isSmallPhone = useMediaQuery(theme.breakpoints.down('sm'));
  const builtinChapters = chapters.filter(ch => ch.isBuiltin);
  const customChapters = chapters.filter(ch => !ch.isBuiltin);
  const enabledChapters = chapters.filter(ch => ch.isEnabled);
  const completedVisibleCount = enabledChapters.filter(ch => completedIds.has(ch.id)).length;

  const renderCard = (ch: MergedTourChapter) => {
    const done = completedIds.has(ch.id);
    return (
      <Paper
        key={ch.id}
        variant="outlined"
        sx={{
          p: 1.75,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          gap: 1,
          opacity: ch.isEnabled ? 1 : 0.65,
          borderColor: !ch.isEnabled ? 'warning.light' : done ? 'success.main' : 'divider',
          transition: 'border-color .15s, background-color .15s',
          '&:hover': { borderColor: 'primary.main', bgcolor: 'action.hover' },
        }}
      >
        <Box onClick={() => ch.isEnabled && onSelectChapter(ch.id)} sx={{ cursor: ch.isEnabled ? 'pointer' : 'default' }}>
          <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 1 }}>
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="subtitle2" fontWeight={700}>{ch.title}</Typography>
              <Stack direction="row" spacing={0.5} flexWrap="wrap" sx={{ mt: 0.5, gap: 0.5 }}>
                <Chip label={ch.tag} size="small" variant="outlined" sx={{ height: 20, fontSize: 11 }} />
                {ch.isBuiltin && ch.customized && (
                  <Chip label={`已修改 v${ch.revisionNo}`} size="small" color="info" variant="outlined" sx={{ height: 20, fontSize: 11 }} />
                )}
                {!ch.isBuiltin && (
                  <Chip label={`录制 v${ch.revisionNo}`} size="small" color="secondary" variant="outlined" sx={{ height: 20, fontSize: 11 }} />
                )}
                {ch.includeInAutoFlow && !ch.isBuiltin && (
                  <Chip label="首次推荐" size="small" color="success" variant="outlined" sx={{ height: 20, fontSize: 11 }} />
                )}
                {!ch.isEnabled && (
                  <Chip label="已停用" size="small" color="warning" sx={{ height: 20, fontSize: 11 }} />
                )}
                {isAdmin && ch.audienceMode === 'roles' && (
                  <Chip label={`指定角色(${ch.allowedRoleIds.length})`} size="small" color="primary" variant="outlined" sx={{ height: 20, fontSize: 11 }} />
                )}
                {isAdmin && ch.audienceMode === 'all' && (
                  <Chip label="全员可见" size="small" color="success" variant="outlined" sx={{ height: 20, fontSize: 11 }} />
                )}
              </Stack>
            </Box>
            {done ? (
              <Chip icon={<CheckCircleOutlineIcon />} label="已完成" size="small" color="success" variant="outlined" />
            ) : (
              <Chip label={`${ch.steps.length} 步`} size="small" color="primary" variant="outlined" />
            )}
          </Box>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.75, lineHeight: 1.5 }}>
            {ch.desc || '按步骤高亮讲解页面操作'}
          </Typography>
        </Box>

        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 0.5, flexWrap: 'wrap', pt: 0.5, borderTop: '1px dashed', borderColor: 'divider' }}>
          <Button
            size="small"
            variant="text"
            startIcon={<PlayArrowIcon />}
            disabled={!ch.isEnabled}
            onClick={() => onSelectChapter(ch.id)}
          >
            开始播放
          </Button>
          {isAdmin && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, flexWrap: 'wrap' }}>
              <Tooltip title={ch.isBuiltin ? '编辑系统内置向导内容（保存时自动备份上一版）' : '编辑/继续录制此向导（保存时自动备份上一版）'}>
                <Button size="small" startIcon={<EditIcon />} onClick={() => onEditChapter(ch)}>
                  编辑
                </Button>
              </Tooltip>
              <Tooltip title="导出此向导 JSON">
                <IconButton size="small" aria-label="导出此向导" onClick={() => onExportChapter(ch)}>
                  <DownloadIcon fontSize="small" />
                </IconButton>
              </Tooltip>
              {ch.revisionCount > 0 && (
                <Tooltip title="查看自动备份的历史版本并一键回滚">
                  <Button size="small" color="info" startIcon={<HistoryIcon />} onClick={() => onOpenRevisions(ch)}>
                    备份({ch.revisionCount})
                  </Button>
                </Tooltip>
              )}
              {ch.isBuiltin && ch.customized && (
                <Tooltip title="恢复系统默认内容（当前修改版会自动备份）">
                  <IconButton size="small" color="warning" aria-label="恢复系统默认" onClick={() => onResetBuiltin(ch)}>
                    <RestoreIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              )}
              {!ch.isBuiltin && (
                <Tooltip title="删除此自定义向导（删除前会自动备份）">
                  <IconButton size="small" color="error" aria-label="删除自定义向导" onClick={() => onDeleteCustom(ch)}>
                    <DeleteOutlineIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              )}
            </Box>
          )}
        </Box>
      </Paper>
    );
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="md"
      fullWidth
      fullScreen={isSmallPhone}
      PaperProps={{ sx: { borderRadius: isSmallPhone ? 0 : '8px' } }}
      data-tour-ui="center-dialog"
    >
      <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1, flexWrap: 'wrap', pb: 1 }}>
        <Box>
          <Typography variant="h6" fontWeight={700}>操作向导中心</Typography>
          <Typography variant="caption" color="text.secondary">
            {isPublic
              ? '公共账号仅手动打开，不自动弹出'
              : isAdmin
                ? '可随时重播、录制新向导，或编辑系统内置向导（每次修改自动备份上一版）'
                : '仅展示当前账号已授权的章节，可随时选择重播'}
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
          {isAdmin && (
            <>
              {onOpenManage && (
                <Button size="small" variant="outlined" color="primary" startIcon={<SettingsIcon />} onClick={onOpenManage}>
                  统一管理
                </Button>
              )}
              <Button size="small" variant="outlined" startIcon={<UploadIcon />} onClick={onImportClick}>
                导入向导
              </Button>
              <Button size="small" variant="outlined" startIcon={<DownloadIcon />} onClick={onExportAll}>
                导出全部
              </Button>
              <Button
                size="small"
                variant="contained"
                color="error"
                startIcon={<FiberManualRecordIcon sx={{ fontSize: 14 }} />}
                onClick={onCreateCustom}
              >
                录制新向导
              </Button>
            </>
          )}
          <IconButton size="small" onClick={onClose} aria-label="关闭">
            <CloseIcon fontSize="small" />
          </IconButton>
        </Box>
      </DialogTitle>
      <DialogContent dividers>
        <Typography variant="subtitle2" fontWeight={700} color="text.secondary" sx={{ mb: 1 }}>
          系统内置向导（{builtinChapters.length} 章）
        </Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 1.5 }}>
          {builtinChapters.map(renderCard)}
        </Box>

        {(customChapters.length > 0 || isAdmin) && (
          <>
            <Divider sx={{ my: 2 }} />
            <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1 }}>
              <Typography variant="subtitle2" fontWeight={700} color="text.secondary">
                管理员录制向导（{customChapters.length} 章）
              </Typography>
            </Box>
            {customChapters.length === 0 ? (
              <Paper variant="outlined" sx={{ p: 2, textAlign: 'center', bgcolor: '#fafbfd' }}>
                <Typography variant="body2" color="text.secondary">
                  暂无管理员录制的自定义向导。点击右上角「录制新向导」，可在真实页面中点选元素快速录制团队专属操作规范。
                </Typography>
              </Paper>
            ) : (
              <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 1.5 }}>
                {customChapters.map(renderCard)}
              </Box>
            )}
          </>
        )}
      </DialogContent>
      <DialogActions sx={{ justifyContent: 'space-between', px: { xs: 1.5, sm: 2.5 }, pb: isSmallPhone ? 'calc(12px + env(safe-area-inset-bottom, 0px))' : 1.5 }}>
        <Typography variant="caption" color="text.secondary">
          已完成 {completedVisibleCount} / {enabledChapters.length} 章
        </Typography>
        <Button onClick={onClose}>关闭</Button>
      </DialogActions>
    </Dialog>
  );
};

export const NextChapterDialog: React.FC<{
  open: boolean;
  doneTitle: string;
  nextChapter: MergedTourChapter | null;
  onContinue: () => void;
  onFinish: () => void;
}> = ({ open, doneTitle, nextChapter, onContinue, onFinish }) => (
  <Dialog open={open} onClose={onFinish} maxWidth="xs" fullWidth PaperProps={{ sx: { borderRadius: '8px' } }} data-tour-ui="next-dialog">
    <DialogTitle sx={{ fontWeight: 700, color: 'success.main' }}>✓ 已完成「{doneTitle}」</DialogTitle>
    <DialogContent>
      <Typography variant="body2" color="text.secondary">
        {nextChapter
          ? `接下来是推荐章节「${nextChapter.title}」（${nextChapter.steps.length} 步），要继续吗？`
          : '全部推荐章节已完成！'}
      </Typography>
    </DialogContent>
    <DialogActions>
      <Button color="inherit" onClick={onFinish}>先到这里</Button>
      {nextChapter && <Button variant="contained" onClick={onContinue}>继续下一章 →</Button>}
    </DialogActions>
  </Dialog>
);

export const ImportTourDialog: React.FC<{
  open: boolean;
  items: ImportedTourChapter[];
  existingChapters: MergedTourChapter[];
  busy: boolean;
  onEditOne: (item: ImportedTourChapter, overwriteExisting: boolean) => void;
  onSaveSelected: (selected: { item: ImportedTourChapter; overwriteExisting: boolean }[]) => void;
  onClose: () => void;
}> = ({ open, items, existingChapters, busy, onEditOne, onSaveSelected, onClose }) => {
  const existingById = new Map(existingChapters.map(ch => [ch.id, ch]));
  const [checked, setChecked] = useState<boolean[]>([]);
  const [overwriteFlags, setOverwriteFlags] = useState<boolean[]>([]);

  useEffect(() => {
    if (!open) return;
    setChecked(items.map(() => true));
    setOverwriteFlags(items.map(it => Boolean(it.chapterId && existingById.has(it.chapterId))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, items]);

  const isSingle = items.length === 1;
  const selectedPayload = items
    .map((item, idx) => ({ item, overwriteExisting: Boolean(overwriteFlags[idx]), picked: Boolean(checked[idx]) }))
    .filter(row => row.picked)
    .map(({ item, overwriteExisting }) => ({ item, overwriteExisting }));

  return (
    <Dialog open={open} onClose={() => { if (!busy) onClose(); }} maxWidth="sm" fullWidth data-tour-ui="import-dialog" PaperProps={{ sx: { borderRadius: '8px' } }}>
      <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', pb: 1 }}>
        <Typography variant="h6" fontWeight={700}>导入向导（共 {items.length} 章）</Typography>
        <IconButton size="small" disabled={busy} onClick={onClose} aria-label="关闭"><CloseIcon fontSize="small" /></IconButton>
      </DialogTitle>
      <DialogContent dividers>
        <Alert severity="info" sx={{ mb: 1.5, fontSize: 12 }}>
          覆盖已有向导前，系统会在事务中自动备份上一版（内置向导首次修改自动保留 <strong>v0 初始版</strong>），随时可回滚。
        </Alert>
        <Stack spacing={1} sx={{ maxHeight: 340, overflowY: 'auto' }}>
          {items.map((item, idx) => {
            const match = item.chapterId ? existingById.get(item.chapterId) : undefined;
            const willOverwrite = Boolean(match && overwriteFlags[idx]);
            return (
              <Paper key={`${item.chapterId || item.title}-${idx}`} variant="outlined" sx={{ p: 1.25 }}>
                <Box sx={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 1 }}>
                  <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.75, minWidth: 0 }}>
                    {!isSingle && (
                      <Checkbox
                        size="small"
                        sx={{ p: 0.25, mt: 0.15 }}
                        checked={Boolean(checked[idx])}
                        onChange={(_, val) => setChecked(prev => prev.map((c, i) => (i === idx ? val : c)))}
                      />
                    )}
                    <Box sx={{ minWidth: 0 }}>
                      <Stack direction="row" spacing={0.5} alignItems="center" flexWrap="wrap">
                        <Typography variant="subtitle2" fontWeight={700}>{item.title}</Typography>
                        <Chip label={`${item.steps.length} 步`} size="small" variant="outlined" sx={{ height: 20, fontSize: 11 }} />
                        {match ? (
                          <Chip
                            label={willOverwrite ? (match.isBuiltin ? '覆盖内置' : '覆盖已有') : '新建副本'}
                            size="small"
                            color={willOverwrite ? 'warning' : 'success'}
                            variant="outlined"
                            sx={{ height: 20, fontSize: 11 }}
                          />
                        ) : (
                          <Chip label="新建向导" size="small" color="success" variant="outlined" sx={{ height: 20, fontSize: 11 }} />
                        )}
                      </Stack>
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25 }}>
                        {item.desc || '（无简介）'}
                      </Typography>
                      {match && (
                        <FormControlLabel
                          sx={{ mt: 0.25 }}
                          control={
                            <Checkbox
                              size="small"
                              checked={Boolean(overwriteFlags[idx])}
                              onChange={(_, val) => setOverwriteFlags(prev => prev.map((c, i) => (i === idx ? val : c)))}
                            />
                          }
                          label={
                            <Typography variant="caption">
                              覆盖原向导「{match.title}」（取消勾选则另存为新向导）
                            </Typography>
                          }
                        />
                      )}
                    </Box>
                  </Box>
                </Box>
              </Paper>
            );
          })}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ justifyContent: 'space-between', px: 2.5, py: 1.5, flexWrap: 'wrap', gap: 1 }}>
        <Button color="inherit" disabled={busy} onClick={onClose}>取消</Button>
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
          {isSingle && (
            <Button
              variant="outlined"
              disabled={busy}
              onClick={() => onEditOne(items[0], Boolean(overwriteFlags[0] && items[0].chapterId && existingById.has(items[0].chapterId)))}
            >
              导入并编辑试播
            </Button>
          )}
          <Button
            variant="contained"
            disabled={busy || selectedPayload.length === 0}
            onClick={() => onSaveSelected(selectedPayload)}
          >
            {busy ? '导入中…' : isSingle ? '直接导入保存' : `导入选中项（${selectedPayload.length} 章）`}
          </Button>
        </Box>
      </DialogActions>
    </Dialog>
  );
};
