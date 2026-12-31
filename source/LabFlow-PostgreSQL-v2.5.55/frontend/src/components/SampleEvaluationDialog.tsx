import React, { useCallback, useEffect, useRef, useState } from 'react';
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
  Divider,
  IconButton,
  InputBase,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import ChatBubbleOutlineIcon from '@mui/icons-material/ChatBubbleOutline';
import CloseIcon from '@mui/icons-material/Close';
import DownloadIcon from '@mui/icons-material/Download';
import ImageOutlinedIcon from '@mui/icons-material/ImageOutlined';
import InsertDriveFileOutlinedIcon from '@mui/icons-material/InsertDriveFileOutlined';
import RateReviewOutlinedIcon from '@mui/icons-material/RateReviewOutlined';
import SendIcon from '@mui/icons-material/Send';
import {
  createSampleInfoEvaluation,
  fetchSampleInfoEvaluationAttachmentBlob,
  getSampleInfoEvaluations,
  requireApiSuccess,
  uploadSampleInfoEvaluationAttachment,
} from '../api/client';
import type {
  SampleInfoEvaluation,
  SampleInfoEvaluationAttachment,
  SampleInfoRecord,
} from '../types';
import { useUser } from '../UserContext';
import { requiresActualSubmitter } from '../utils/sampleSubmitter';

const DEFAULT_QUICK_REASONS = [
  '数据异常',
  '图谱/峰形异常',
  '未检出目标物',
  '样品前处理问题',
  '检测方法不匹配',
];

const ALLOWED_IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'];
const ALLOWED_DOC_EXTS = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'txt'];
const MAX_FILES = 5;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_DOC_BYTES = 50 * 1024 * 1024;
const R = '8px';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fileExt(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx + 1).toLowerCase() : '';
}

function isImageFile(file: File): boolean {
  return file.type.startsWith('image/') || ALLOWED_IMAGE_EXTS.includes(fileExt(file.name));
}

function timestampName(ext = 'png'): string {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `截图_${hh}${mm}${ss}.${ext}`;
}

interface PendingAttachment {
  key: string;
  file: File;
  isImage: boolean;
  previewUrl?: string;
}

const EvalImageThumb: React.FC<{
  att: SampleInfoEvaluationAttachment;
  onPreview: (url: string, att: SampleInfoEvaluationAttachment) => void;
}> = ({ att, onPreview }) => {
  const [url, setUrl] = useState<string>('');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let created = '';
    fetchSampleInfoEvaluationAttachmentBlob(att.id, false)
      .then(blob => {
        if (!active) return;
        created = URL.createObjectURL(blob);
        setUrl(created);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [att.id]);

  if (failed) {
    return (
      <Chip
        size="small"
        variant="outlined"
        icon={<InsertDriveFileOutlinedIcon fontSize="small" />}
        label={`${att.file_name}（预览失败）`}
        sx={{ borderRadius: '6px', maxWidth: 200 }}
      />
    );
  }
  if (!url) {
    return (
      <Box sx={{ width: 72, height: 72, borderRadius: '8px', bgcolor: '#eef2f6', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <CircularProgress size={16} />
      </Box>
    );
  }
  return (
    <Box
      component="img"
      src={url}
      alt={att.file_name}
      title={`${att.file_name}（点击查看大图）`}
      onClick={() => onPreview(url, att)}
      sx={{
        width: 72,
        height: 72,
        objectFit: 'cover',
        borderRadius: '8px',
        border: '1px solid #d0d7e2',
        cursor: 'pointer',
        '&:hover': { opacity: 0.88, borderColor: '#1976d2' },
      }}
    />
  );
};

export interface SampleEvaluationDialogProps {
  open: boolean;
  record: SampleInfoRecord | null;
  onClose: () => void;
  onUpdated?: (updated: SampleInfoRecord) => void;
}

export default function SampleEvaluationDialog({
  open,
  record,
  onClose,
  onUpdated,
}: SampleEvaluationDialogProps) {
  const { user } = useUser();
  const requireName = requiresActualSubmitter(user);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const listEndRef = useRef<HTMLDivElement | null>(null);

  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [items, setItems] = useState<SampleInfoEvaluation[]>([]);
  const [quickReasons, setQuickReasons] = useState<string[]>(DEFAULT_QUICK_REASONS);
  const [detailRecord, setDetailRecord] = useState<SampleInfoRecord | null>(record);
  const [canEvaluate, setCanEvaluate] = useState(false);
  const [canReply, setCanReply] = useState(false);
  const [mode, setMode] = useState<'evaluation' | 'reply'>('evaluation');
  const [evalResult, setEvalResult] = useState<'有效' | '无效'>('有效');
  const [content, setContent] = useState('');
  const [authorName, setAuthorName] = useState('');
  const [pendingFiles, setPendingFiles] = useState<PendingAttachment[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [lightbox, setLightbox] = useState<{ url: string; att: SampleInfoEvaluationAttachment } | null>(null);

  const clearPendingFiles = useCallback(() => {
    setPendingFiles(prev => {
      prev.forEach(item => { if (item.previewUrl) URL.revokeObjectURL(item.previewUrl); });
      return [];
    });
  }, []);

  useEffect(() => () => {
    setPendingFiles(prev => {
      prev.forEach(item => { if (item.previewUrl) URL.revokeObjectURL(item.previewUrl); });
      return [];
    });
  }, []);

  const load = useCallback(async (targetId: number) => {
    setLoading(true);
    setError('');
    try {
      const data = requireApiSuccess(await getSampleInfoEvaluations(targetId), '加载评价记录失败');
      if (!data) throw new Error('未返回评价数据');
      setDetailRecord(data.record);
      setItems(data.items || []);
      setQuickReasons(data.quick_reasons?.length ? data.quick_reasons : DEFAULT_QUICK_REASONS);
      setCanEvaluate(Boolean(data.can_evaluate));
      setCanReply(Boolean(data.can_reply));
      setMode(data.can_evaluate ? 'evaluation' : 'reply');
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '加载评价记录失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open || !record) return;
    setDetailRecord(record);
    setItems([]);
    setQuickReasons(DEFAULT_QUICK_REASONS);
    setContent('');
    setAuthorName('');
    setEvalResult('有效');
    setError('');
    setLightbox(null);
    clearPendingFiles();
    void load(record.id);
  }, [open, record?.id, load, clearPendingFiles]);

  const activeRecord = detailRecord || record;
  const seqLabel = activeRecord
    ? activeRecord.display_seq || `#${activeRecord.seq_no ?? activeRecord.id}`
    : '';

  const addFiles = (incoming: File[]) => {
    if (!incoming.length) return;
    setError('');
    setPendingFiles(prev => {
      const next = [...prev];
      const errors: string[] = [];
      for (const file of incoming) {
        if (next.length >= MAX_FILES) {
          errors.push(`单条评价/回复最多上传 ${MAX_FILES} 个附件`);
          break;
        }
        const ext = fileExt(file.name);
        const img = ALLOWED_IMAGE_EXTS.includes(ext) || file.type.startsWith('image/');
        const doc = ALLOWED_DOC_EXTS.includes(ext);
        if (!img && !doc) {
          errors.push(`不支持的文件格式：${file.name}`);
          continue;
        }
        if (img && !ALLOWED_IMAGE_EXTS.includes(ext)) {
          errors.push(`不支持的图片格式：${file.name}`);
          continue;
        }
        if (img && file.size > MAX_IMAGE_BYTES) {
          errors.push(`图片超过 20MB：${file.name}`);
          continue;
        }
        if (!img && file.size > MAX_DOC_BYTES) {
          errors.push(`文件超过 50MB：${file.name}`);
          continue;
        }
        next.push({
          key: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          file,
          isImage: img,
          previewUrl: img ? URL.createObjectURL(file) : undefined,
        });
      }
      if (errors.length > 0) setError(errors[0]);
      return next;
    });
  };

  const removePendingFile = (key: string) => {
    setPendingFiles(prev => {
      const target = prev.find(item => item.key === key);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter(item => item.key !== key);
    });
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLElement>) => {
    const pastedFiles: File[] = [];
    const itemsList = event.clipboardData?.items;
    if (itemsList) {
      for (let i = 0; i < itemsList.length; i += 1) {
        const item = itemsList[i];
        if (item.kind === 'file') {
          const blob = item.getAsFile();
          if (blob) {
            if (isImageFile(blob) && (!blob.name || blob.name === 'image.png')) {
              const ext = fileExt(blob.name) || blob.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
              pastedFiles.push(new File([blob], timestampName(ALLOWED_IMAGE_EXTS.includes(ext) ? ext : 'png'), { type: blob.type || 'image/png' }));
            } else {
              pastedFiles.push(blob);
            }
          }
        }
      }
    }
    if (pastedFiles.length > 0) {
      event.preventDefault();
      addFiles(pastedFiles);
    }
  };

  const handleDrop = (event: React.DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragOver(false);
    const dropped = Array.from(event.dataTransfer?.files || []);
    if (dropped.length > 0) addFiles(dropped);
  };

  const appendQuickReason = (reason: string) => {
    setContent(current => {
      const trimmed = current.trim();
      if (!trimmed) return reason;
      if (trimmed.includes(reason)) return trimmed;
      return `${trimmed}；${reason}`;
    });
  };

  const downloadAttachment = async (att: SampleInfoEvaluationAttachment) => {
    try {
      const blob = await fetchSampleInfoEvaluationAttachmentBlob(att.id, true);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = att.file_name;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      setError(`下载附件「${att.file_name}」失败`);
    }
  };

  const handleSubmit = async () => {
    if (!activeRecord || submitting) return;
    const trimmedContent = content.trim();
    const trimmedAuthor = authorName.trim();
    if (requireName) {
      if (
        !trimmedAuthor
        || ['未知', '请填写实际送样人', '请选择送样人'].includes(trimmedAuthor)
        || trimmedAuthor === user?.username
      ) {
        setError('公共账号请填写实际评价人/回复人真实姓名');
        return;
      }
    }
    if (mode === 'evaluation') {
      if (evalResult === '无效' && !trimmedContent) {
        setError('选择「无效」时必须填写原因分析');
        return;
      }
    } else if (!trimmedContent && pendingFiles.length === 0) {
      setError('请输入回复内容或上传附件');
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      const res = requireApiSuccess(
        await createSampleInfoEvaluation(activeRecord.id, {
          entry_type: mode,
          eval_result: mode === 'evaluation' ? evalResult : '',
          content: trimmedContent,
          author_name: requireName ? trimmedAuthor : '',
          has_attachments: pendingFiles.length > 0,
        }),
        '提交失败',
      );
      if (!res) throw new Error('提交未返回结果');
      const [entry, updated] = res;
      const uploadedAttachments: SampleInfoEvaluationAttachment[] = [];
      let uploadWarning = '';
      for (const item of pendingFiles) {
        try {
          const attRes = requireApiSuccess(
            await uploadSampleInfoEvaluationAttachment(activeRecord.id, entry.id, item.file),
            `附件 ${item.file.name} 上传失败`,
          );
          if (attRes) uploadedAttachments.push(attRes);
        } catch (err: unknown) {
          uploadWarning = err instanceof Error ? err.message : `附件 ${item.file.name} 上传失败`;
        }
      }
      const finalEntry: SampleInfoEvaluation = { ...entry, attachments: uploadedAttachments };
      setItems(prev => [...prev, finalEntry]);
      setDetailRecord(updated);
      setContent('');
      clearPendingFiles();
      onUpdated?.(updated);
      if (uploadWarning) setError(`文字已保存，但部分附件上传失败：${uploadWarning}`);
      window.setTimeout(() => listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }), 60);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '提交失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" PaperProps={{ sx: { width: 640, maxWidth: '96vw' } }}>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, pb: 1 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
            <RateReviewOutlinedIcon fontSize="small" sx={{ color: '#2e7d32' }} />
            <Typography variant="subtitle1" fontWeight={700} noWrap>
              检测评价与讨论{seqLabel ? ` · ${seqLabel}` : ''}
            </Typography>
          </Box>
          {activeRecord?.eval_status && (
            <Chip
              size="small"
              label={`最新：${activeRecord.eval_status}`}
              color={activeRecord.eval_status === '有效' ? 'success' : 'error'}
              sx={{ height: 22, fontSize: 11.5, fontWeight: 700 }}
            />
          )}
        </DialogTitle>

        <DialogContent dividers sx={{ display: 'flex', flexDirection: 'column', gap: 1.25, bgcolor: '#f8fafc' }}>
          {activeRecord && (
            <Box className="lf-squircle" sx={{ '--lf-r': '8px', px: 1.25, py: 0.9, bgcolor: '#fff', border: '1px solid #e2e8f0', fontSize: 12.5, lineHeight: 1.55 }}>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.25 }}>
                <span><strong>类型：</strong>{activeRecord.detection_type || '-'}</span>
                <span><strong>批号：</strong>{activeRecord.batch_no || '-'}</span>
                <span><strong>送样人：</strong>{activeRecord.user_name || '-'}</span>
                <span><strong>项目：</strong>{activeRecord.project_name || '-'}</span>
              </Box>
              {activeRecord.detection_date && (
                <Typography variant="caption" color="text.secondary" display="block">
                  完成检测时间：{activeRecord.detection_date.replace('T', ' ').slice(0, 19)}
                </Typography>
              )}
            </Box>
          )}

          {error && <Alert severity="error" onClose={() => setError('')} sx={{ py: 0.5 }}>{error}</Alert>}

          <Box sx={{ minHeight: 110, maxHeight: 300, overflowY: 'auto', pr: 0.5 }}>
            {loading ? (
              <Box sx={{ display: 'flex', justifyContent: 'center', py: 3 }}>
                <CircularProgress size={24} />
              </Box>
            ) : items.length === 0 ? (
              <Typography variant="body2" color="text.secondary" sx={{ textAlign: 'center', py: 4 }}>
                暂无评价或回复，欢迎发表第一条评价。
              </Typography>
            ) : (
              <Stack spacing={1}>
                {items.map(item => {
                  const isReply = item.entry_type === 'reply';
                  const isInvalid = item.eval_result === '无效';
                  const atts = item.attachments || [];
                  const images = atts.filter(a => a.is_image);
                  const docs = atts.filter(a => !a.is_image);
                  return (
                    <Box
                      key={item.id}
                      className="lf-squircle"
                      sx={{
                        '--lf-r': '8px',
                        p: 1.1,
                        border: '1px solid',
                        borderColor: isReply ? '#e2e8f0' : isInvalid ? '#ffcdd2' : '#c8e6c9',
                        bgcolor: isReply ? '#fff' : isInvalid ? '#fff5f5' : '#f4fbf5',
                        ml: isReply ? 2.5 : 0,
                      }}
                    >
                      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.65, mb: 0.4 }}>
                        <Chip
                          size="small"
                          icon={isReply ? <ChatBubbleOutlineIcon sx={{ fontSize: '13px !important' }} /> : undefined}
                          label={isReply ? '回复评论' : item.eval_result === '无效' ? '检测无效' : '检测有效'}
                            sx={{
                              height: 20,
                              fontSize: 11,
                              fontWeight: 700,
                              bgcolor: isReply ? '#e3f2fd' : isInvalid ? '#ffebee' : '#e8f5e9',
                              color: isReply ? '#1565c0' : isInvalid ? '#c62828' : '#2e7d32',
                            }}
                        />
                        <Typography variant="body2" fontWeight={700} sx={{ fontSize: 12.5 }}>
                          {item.author_name || item.author_account}
                        </Typography>
                        {item.author_role && (
                          <Typography variant="caption" sx={{ px: 0.6, py: 0.1, borderRadius: '4px', bgcolor: '#eef2f6', color: '#475569', fontSize: 10.5 }}>
                            {item.author_role}
                          </Typography>
                        )}
                        {item.author_account && item.author_account !== item.author_name && (
                          <Typography variant="caption" color="text.secondary" sx={{ fontSize: 11 }}>
                            （账号：{item.author_account}）
                          </Typography>
                        )}
                        <Typography variant="caption" color="text.secondary" sx={{ ml: 'auto', fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
                          {item.created_at}
                        </Typography>
                      </Box>
                      {item.content ? (
                        <Typography variant="body2" sx={{ fontSize: 13, lineHeight: 1.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                          {item.content}
                        </Typography>
                      ) : atts.length === 0 ? (
                        <Typography variant="caption" color="text.secondary">未填写补充说明</Typography>
                      ) : null}
                      {images.length > 0 && (
                        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, mt: 0.75 }}>
                          {images.map(att => (
                            <EvalImageThumb key={att.id} att={att} onPreview={(url, target) => setLightbox({ url, att: target })} />
                          ))}
                        </Box>
                      )}
                      {docs.length > 0 && (
                        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.6, mt: 0.75 }}>
                          {docs.map(att => (
                            <Box
                              key={att.id}
                              onClick={() => void downloadAttachment(att)}
                              className="lf-squircle"
                              sx={{
                                '--lf-r': '6px',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 0.6,
                                px: 0.9,
                                py: 0.5,
                                border: '1px solid #d0d7e2',
                                bgcolor: '#fafbfd',
                                cursor: 'pointer',
                                maxWidth: '100%',
                                '&:hover': { bgcolor: '#eef3fb', borderColor: '#90caf9' },
                              }}
                            >
                              <InsertDriveFileOutlinedIcon sx={{ fontSize: 16, color: '#1565c0', flexShrink: 0 }} />
                              <Typography variant="caption" sx={{ fontWeight: 600, maxWidth: 210 }} noWrap title={att.file_name}>
                                {att.file_name}
                              </Typography>
                              <Typography variant="caption" color="text.secondary" sx={{ fontSize: 10.5, flexShrink: 0 }}>
                                {formatBytes(att.file_size)}
                              </Typography>
                            </Box>
                          ))}
                        </Box>
                      )}
                    </Box>
                  );
                })}
                <div ref={listEndRef} />
              </Stack>
            )}
          </Box>

          {(canEvaluate || canReply) ? (
            <Box
              onDragOver={e => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={handleDrop}
              className="lf-squircle"
              sx={{
                '--lf-r': '8px',
                border: dragOver ? '1.5px dashed #1976d2' : '1px solid #d0d7e2',
                bgcolor: dragOver ? '#f0f7ff' : '#fff',
                transition: 'border-color 150ms ease, box-shadow 150ms ease',
                '&:focus-within': {
                  borderColor: mode === 'evaluation' && evalResult === '无效' ? '#d32f2f' : '#2e7d32',
                  boxShadow: mode === 'evaluation' && evalResult === '无效'
                    ? '0 0 0 2px rgba(211,47,47,0.12)'
                    : '0 0 0 2px rgba(46,125,50,0.12)',
                },
                overflow: 'hidden',
              }}
            >
              {/* Composer Header */}
              <Box sx={{ px: 1.25, py: 0.9, bgcolor: '#fafbfd', borderBottom: '1px solid #edf0f5', display: 'flex', flexDirection: 'column', gap: 0.75 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 0.75 }}>
                  {canEvaluate && canReply ? (
                    <ToggleButtonGroup
                      size="small"
                      exclusive
                      value={mode}
                      onChange={(_, next) => { if (next) { setMode(next); setError(''); } }}
                      sx={{ '& .MuiToggleButton-root': { py: 0.25, px: 1.1, fontSize: 12, borderRadius: '6px' } }}
                    >
                      <ToggleButton value="evaluation">新增检测评价</ToggleButton>
                      <ToggleButton value="reply">回复评论</ToggleButton>
                    </ToggleButtonGroup>
                  ) : (
                    <Typography variant="caption" fontWeight={700} color="text.secondary">
                      {canEvaluate ? '新增检测评价' : '回复评论'}
                    </Typography>
                  )}

                  {mode === 'evaluation' && (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                      <Typography variant="caption" fontWeight={700} color="text.secondary">是否有效：</Typography>
                      <ToggleButtonGroup
                        size="small"
                        exclusive
                        value={evalResult}
                        onChange={(_, next) => { if (next) { setEvalResult(next); setError(''); } }}
                      >
                        <ToggleButton
                          value="有效"
                          sx={{ px: 1.35, py: 0.2, fontSize: 12, '&.Mui-selected': { bgcolor: '#e8f5e9', color: '#2e7d32', fontWeight: 700 } }}
                        >
                          有效
                        </ToggleButton>
                        <ToggleButton
                          value="无效"
                          sx={{ px: 1.35, py: 0.2, fontSize: 12, '&.Mui-selected': { bgcolor: '#ffebee', color: '#c62828', fontWeight: 700 } }}
                        >
                          无效
                        </ToggleButton>
                      </ToggleButtonGroup>
                    </Box>
                  )}
                </Box>

                {requireName && (
                  <Box sx={{ display: 'flex', gap: 0.75, alignItems: 'center', flexWrap: 'wrap' }}>
                    <TextField
                      size="small"
                      required
                      label={mode === 'evaluation' ? '实际评价人姓名' : '实际回复人姓名'}
                      placeholder="请填写真实姓名（不可填公共账号名）"
                      value={authorName}
                      onChange={e => setAuthorName(e.target.value)}
                      sx={{ flex: '1 1 190px', bgcolor: '#fff' }}
                    />
                    {activeRecord?.user_name && (
                      <Button
                        size="small"
                        variant="outlined"
                        onClick={() => setAuthorName(activeRecord.user_name)}
                        sx={{ borderRadius: R, whiteSpace: 'nowrap', bgcolor: '#fff' }}
                      >
                        同送样人（{activeRecord.user_name}）
                      </Button>
                    )}
                  </Box>
                )}

                {mode === 'evaluation' && quickReasons.length > 0 && (
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                    {quickReasons.map(reason => (
                      <Chip
                        key={reason}
                        size="small"
                        variant="outlined"
                        label={reason}
                        onClick={() => appendQuickReason(reason)}
                        sx={{ height: 22, fontSize: 11.5, borderRadius: '6px', cursor: 'pointer', bgcolor: '#fff' }}
                      />
                    ))}
                  </Box>
                )}
              </Box>

              {/* DingTalk-style seamless input area */}
              <Box sx={{ px: 1.25, pt: 0.9, pb: 0.5 }}>
                <InputBase
                  fullWidth
                  multiline
                  minRows={3}
                  maxRows={6}
                  placeholder={
                    mode === 'reply'
                      ? '输入分析说明或处理意见，可直接粘贴截图或拖入文件…'
                      : evalResult === '无效'
                        ? '请描述异常现象、数据偏差或可能原因（必填），可粘贴截图或拖入文件…'
                        : '输入补充说明（选填），可粘贴截图或拖入文件…'
                  }
                  value={content}
                  onChange={e => setContent(e.target.value)}
                  onPaste={handlePaste}
                  onKeyDown={e => {
                    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                      e.preventDefault();
                      void handleSubmit();
                    }
                  }}
                  sx={{ fontSize: 13.5, lineHeight: 1.55 }}
                />

                {pendingFiles.length > 0 && (
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, mt: 0.75, pb: 0.5 }}>
                    {pendingFiles.map(item => (
                      <Box
                        key={item.key}
                        sx={{
                          position: 'relative',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 0.5,
                          borderRadius: '8px',
                          border: '1px solid #d0d7e2',
                          bgcolor: '#f8fafc',
                          p: item.isImage ? 0.3 : '4px 24px 4px 8px',
                        }}
                      >
                        {item.isImage && item.previewUrl ? (
                          <Box component="img" src={item.previewUrl} alt={item.file.name} sx={{ width: 52, height: 52, objectFit: 'cover', borderRadius: '6px' }} />
                        ) : (
                          <>
                            <InsertDriveFileOutlinedIcon sx={{ fontSize: 15, color: '#1565c0' }} />
                            <Typography variant="caption" sx={{ maxWidth: 160 }} noWrap title={item.file.name}>
                              {item.file.name}
                            </Typography>
                            <Typography variant="caption" color="text.secondary" sx={{ fontSize: 10.5 }}>
                              {formatBytes(item.file.size)}
                            </Typography>
                          </>
                        )}
                        <IconButton
                          size="small"
                          aria-label={`移除附件${item.file.name}`}
                          onClick={() => removePendingFile(item.key)}
                          sx={{
                            position: 'absolute',
                            top: -6,
                            right: -6,
                            width: 18,
                            height: 18,
                            bgcolor: '#475569',
                            color: '#fff',
                            '&:hover': { bgcolor: '#c62828' },
                          }}
                        >
                          <CloseIcon sx={{ fontSize: 12 }} />
                        </IconButton>
                      </Box>
                    ))}
                  </Box>
                )}
              </Box>

              <Divider sx={{ borderColor: '#edf0f5' }} />

              {/* Composer toolbar */}
              <Box sx={{ px: 1, py: 0.65, display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap' }}>
                <input
                  ref={imageInputRef}
                  type="file"
                  hidden
                  multiple
                  accept=".png,.jpg,.jpeg,.webp,.gif,.bmp,image/*"
                  onChange={e => { addFiles(Array.from(e.target.files || [])); e.target.value = ''; }}
                />
                <input
                  ref={fileInputRef}
                  type="file"
                  hidden
                  multiple
                  accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.png,.jpg,.jpeg,.webp,.gif,.bmp"
                  onChange={e => { addFiles(Array.from(e.target.files || [])); e.target.value = ''; }}
                />
                <Tooltip title="上传图片（单张 ≤ 20MB）">
                  <IconButton size="small" onClick={() => imageInputRef.current?.click()} sx={{ color: '#475569' }}>
                    <ImageOutlinedIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
                <Tooltip title="上传文件（单个 ≤ 50MB，最多 5 个）">
                  <IconButton size="small" onClick={() => fileInputRef.current?.click()} sx={{ color: '#475569' }}>
                    <AttachFileIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
                <Typography variant="caption" color="text.secondary" sx={{ fontSize: 11, ml: 0.25, flex: '1 1 160px' }}>
                  支持 Ctrl+V 粘贴截图 / 拖拽文件 · Ctrl+Enter 发送
                </Typography>
                <Button
                  size="small"
                  variant="contained"
                  startIcon={submitting ? <CircularProgress size={13} color="inherit" /> : <SendIcon sx={{ fontSize: 14 }} />}
                  disabled={submitting || loading}
                  onClick={() => void handleSubmit()}
                  sx={{
                    minHeight: 30,
                    px: 1.5,
                    bgcolor: mode === 'evaluation' && evalResult === '无效' ? '#c62828' : '#2e7d32',
                    '&:hover': { bgcolor: mode === 'evaluation' && evalResult === '无效' ? '#b71c1c' : '#1b5e20' },
                  }}
                >
                  {submitting ? '发送中…' : mode === 'reply' ? '发送回复' : '提交评价'}
                </Button>
              </Box>
            </Box>
          ) : (
            <Alert severity="info" sx={{ py: 0.5 }}>
              当前账号仅可查看评价与讨论记录。
            </Alert>
          )}
        </DialogContent>

        <DialogActions sx={{ px: 2, py: 1 }}>
          <Button onClick={onClose}>关闭</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(lightbox)} onClose={() => setLightbox(null)} maxWidth="lg">
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2, py: 1 }}>
          <Typography variant="subtitle2" fontWeight={700} noWrap>{lightbox?.att.file_name}</Typography>
          <IconButton size="small" onClick={() => setLightbox(null)}><CloseIcon fontSize="small" /></IconButton>
        </DialogTitle>
        <DialogContent dividers sx={{ textAlign: 'center', bgcolor: '#0f172a', p: 1.5 }}>
          {lightbox && (
            <Box
              component="img"
              src={lightbox.url}
              alt={lightbox.att.file_name}
              sx={{ maxWidth: '88vw', maxHeight: '72vh', objectFit: 'contain', borderRadius: '4px' }}
            />
          )}
        </DialogContent>
        <DialogActions>
          {lightbox && (
            <Button size="small" startIcon={<DownloadIcon />} onClick={() => void downloadAttachment(lightbox.att)}>
              下载原图
            </Button>
          )}
          <Button size="small" onClick={() => setLightbox(null)}>关闭</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
