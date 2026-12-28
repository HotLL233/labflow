import React from 'react';
import {
  Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle,
  Divider, IconButton, Paper, Stack, Tooltip, Typography,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutline';
import EditIcon from '@mui/icons-material/Edit';
import HistoryIcon from '@mui/icons-material/History';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';
import RestoreIcon from '@mui/icons-material/Restore';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import type { MergedTourChapter } from './types';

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
          完成或跳过后状态将同步至服务器，换任何电脑登录都不会再自动弹出；后续可随时在右上角头像菜单 →「操作向导」重新打开。
        </Typography>
      </DialogContent>
      <DialogActions sx={{ justifyContent: 'space-between', px: 2.5, py: 1.5 }}>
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
  onEditChapter,
  onOpenRevisions,
  onResetBuiltin,
  onDeleteCustom,
  onClose,
}) => {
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
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth PaperProps={{ sx: { borderRadius: '8px' } }} data-tour-ui="center-dialog">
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
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          {isAdmin && (
            <Button
              size="small"
              variant="contained"
              color="error"
              startIcon={<FiberManualRecordIcon sx={{ fontSize: 14 }} />}
              onClick={onCreateCustom}
            >
              录制新向导
            </Button>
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
      <DialogActions sx={{ justifyContent: 'space-between', px: 2.5 }}>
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
