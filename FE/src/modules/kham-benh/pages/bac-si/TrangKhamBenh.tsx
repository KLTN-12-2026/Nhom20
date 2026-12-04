import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { useAppToast } from '@/components/ui/use-app-toast';
import { useRealtimeEvent } from '@/hooks/use-realtime-event';
import { examinationApi } from '../../api/examination.api';
import type { PrescriptionWarning, WarningAiSuggestionResult } from '../../types/examination.types';
import { usePrescriptionMedicines } from '@/modules/thuoc/hooks/use-prescription-medicines';
import { KhamChuyenKhoa } from '../../components/kham-chuyen-khoa/KhamChuyenKhoa';
import { ServiceOrdersPanel } from '@/modules/chi-dinh-dich-vu';
import { WaitingVisitsPanel } from '../../components/WaitingVisitsPanel';
import { waitingVisitsApi } from '../../api/waiting-visits.api';
import { getApiErrorMessage } from '@/services/axios-client';
import '@/components/ui/admin-crud.css';
import '@/modules/thuoc/medicine-inventory.css';
import '@/modules/bac-si/doctor-workspace.css';
import './TrangKhamBenh.css';
import { useAuthStore } from '@/stores/auth.store';

const LOCAL_DRAFT_PREFIX = 'smart_clinic_draft_';
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000; // Hết hạn nháp sau 24 giờ

function getLocalDraftKey(id: number, userId?: number | null) {
  return `${LOCAL_DRAFT_PREFIX}${userId ? `${userId}_` : ''}${id}`;
}

function saveLocalDraft(id: number, data: any, userId?: number | null) {
  try {
    localStorage.setItem(
      getLocalDraftKey(id, userId),
      JSON.stringify({ ...data, pending: true, savedAt: Date.now() }),
    );
  } catch (e) {
    console.warn('Không thể lưu draft vào localStorage', e);
  }
}

function getLocalDraft(id: number, userId?: number | null) {
  try {
    const key = getLocalDraftKey(id, userId);
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed.savedAt && Date.now() - parsed.savedAt > DRAFT_TTL_MS) {
      localStorage.removeItem(key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function clearLocalDraft(id: number, userId?: number | null) {
  try {
    localStorage.removeItem(getLocalDraftKey(id, userId));
  } catch (e) {
    console.warn('Không thể xóa draft khỏi localStorage', e);
  }
}

function formatVietnameseDate(value: string) {
  if (!value) return '';
  const [year, month, day] = value.split('-');
  return year && month && day ? `${day}/${month}/${year}` : '';
}

export default function TrangKhamBenh() {
  const [params] = useSearchParams();
  // Mỗi ID có form riêng: không dùng dữ liệu A với ID B trong lúc React đổi route.
  return <ExaminationSession key={params.get('luotKhamId') ?? 'active'} />;
}

function ExaminationSession() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { showToast } = useAppToast();
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [vitals, setVitals] = useState({ bloodPressure: '', heartRate: '', temperature: '' });
  const [symptoms, setSymptoms] = useState('');
  const [specialtyContent, setSpecialtyContent] = useState<Record<string, string | number | null>>({});
  const [diagnosis, setDiagnosis] = useState('');
  const [icd10Code, setIcd10Code] = useState('');
  const [doctorNotes, setDoctorNotes] = useState('');
  const [conclusion, setConclusion] = useState('');
  const [followUpDate, setFollowUpDate] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [, setIsAutoSaving] = useState(false);
  const [isSafetyChecking, setIsSafetyChecking] = useState(false);
  const [, setLastSavedAt] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<PrescriptionWarning[]>([]);
  const [aiSuggestions, setAiSuggestions] = useState<Record<number, WarningAiSuggestionResult>>({});
  const [aiSuggestionMessages, setAiSuggestionMessages] = useState<Record<number, string>>({});
  const [explainingWarningId, setExplainingWarningId] = useState<number | null>(null);
  const [showPrescriptionValidation, setShowPrescriptionValidation] = useState(false);
  const [warningToDismiss, setWarningToDismiss] = useState<PrescriptionWarning | null>(null);
  const [dismissReason, setDismissReason] = useState('');
  const [showCompleteWithoutMedicineModal, setShowCompleteWithoutMedicineModal] = useState(false);
  const [completionValidation, setCompletionValidation] = useState({
    symptoms: false,
    diagnosis: false,
    conclusion: false,
  });
  const [medicineSearch, setMedicineSearch] = useState('');
  const [activePrescriptionIndex, setActivePrescriptionIndex] = useState<number | null>(null);
  const user = useAuthStore((state) => state.user);
  const draftHydratedRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const saveQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const transitionRef = useRef(false);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const safetyCheckKeyRef = useRef('');
  const followUpDatePickerRef = useRef<HTMLInputElement>(null);
  const diagnosisRef = useRef<HTMLInputElement>(null);
  const conclusionRef = useRef<HTMLTextAreaElement>(null);
  const symptomsRef = useRef<HTMLTextAreaElement>(null);

  const openFollowUpDatePicker = () => {
    const picker = followUpDatePickerRef.current;
    if (!picker) return;
    try {
      picker.showPicker();
    } catch {
      picker.click();
    }
  };

  const [prescriptions, setPrescriptions] = useState([
    { medicineId: '', medicineKeyword: '', quantity: '1', dosage: '', frequency: '', days: '1', instructions: '' },
  ]);
  const { medicines, isLoading: isMedicineLoading, error: medicineError } = usePrescriptionMedicines(medicineSearch);

  // --- Tải thông tin lượt khám theo luotKhamId hoặc tự khôi phục lượt khám đang mở ---
  const luotKhamId = Number(searchParams.get('luotKhamId'));
  const [visit, setVisit] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const activeVisitId = luotKhamId || visit?.id;

  const loadWarnings = useCallback(async (targetVisitId?: number) => {
    const id = targetVisitId || activeVisitId;
    if (!id || isNaN(id)) return;
    try {
      const response = await examinationApi.getWarnings(id);
      if (!mountedRef.current) return;
      setWarnings(response.data.data ?? []);
    } catch {
      // Chưa có đơn thuốc thì không hiển thị cảnh báo và không chặn thao tác khám.
      setWarnings([]);
    }
  }, [activeVisitId]);

  const reload = useCallback(async () => {
    let currentId = luotKhamId;
    if (!currentId || isNaN(currentId)) {
      setIsLoading(true);
      setError(null);
      try {
        const activeRes = await examinationApi.getActiveVisit();
        if (!mountedRef.current) return;
        if (activeRes.data.data?.id) {
          currentId = activeRes.data.data.id;
          navigate(`/bac-si/kham-benh?luotKhamId=${currentId}`, { replace: true });
        } else {
          setIsLoading(false);
          return;
        }
      } catch {
        setIsLoading(false);
        return;
      }
    }

    setIsLoading(true);
    setError(null);
    try {
      const response = await examinationApi.getVisit(currentId);
      if (!mountedRef.current) return;
      const visitData = response.data.data;
      setVisit(visitData);
      const draft = visitData?.draft;

      // So sánh dữ liệu nháp trên server và bộ nhớ tạm localStorage
      const localDraft = getLocalDraft(currentId, user?.id);
      const serverUpdatedTime = draft?.updatedAt ? new Date(draft.updatedAt).getTime() : 0;
      const shouldUseLocal = visitData?.status !== 'DA_HOAN_TAT' && visitData?.status !== 'DA_HUY' && localDraft && (
        localDraft.pending ||
        !draft ||
        (localDraft.savedAt && localDraft.savedAt > serverUpdatedTime) ||
        (localDraft.symptoms && !draft.trieuChung && !draft.symptoms) ||
        (localDraft.diagnosis && !draft.chanDoan && !draft.diagnosis)
      );

      if (shouldUseLocal && draftHydratedRef.current !== currentId) {
        draftHydratedRef.current = currentId;
        if (localDraft.vitals) setVitals(localDraft.vitals);
        if (localDraft.symptoms !== undefined) setSymptoms(localDraft.symptoms);
        if (localDraft.specialtyContent) setSpecialtyContent(localDraft.specialtyContent);
        if (localDraft.diagnosis !== undefined) setDiagnosis(localDraft.diagnosis);
        if (localDraft.icd10Code !== undefined) setIcd10Code(localDraft.icd10Code);
        if (localDraft.conclusion !== undefined) setConclusion(localDraft.conclusion);
        if (localDraft.doctorNotes !== undefined) setDoctorNotes(localDraft.doctorNotes);
        if (localDraft.followUpDate !== undefined) setFollowUpDate(localDraft.followUpDate);
        if (localDraft.prescriptions?.length) setPrescriptions(localDraft.prescriptions);
        setLastSavedAt(draft?.updatedAt ?? draft?.submittedAt ?? null);
        setIsDirty(true);
        showToast('Đã khôi phục dữ liệu phiên khám chưa lưu từ phiên trước', 'info');
      } else if (draft && draftHydratedRef.current !== currentId) {
        draftHydratedRef.current = currentId;
        setVitals({
          bloodPressure: String(draft.vitals?.bloodPressure ?? ''),
          heartRate: String(draft.vitals?.heartRate ?? ''),
          temperature: String(draft.vitals?.temperature ?? ''),
        });
        setSymptoms(draft.symptoms ?? '');
        // Ưu tiên dữ liệu JSONB chuyên khoa, vẫn đọc nội dung cũ để không mất hồ sơ trước đây.
        setSpecialtyContent(draft.specialtyData ?? draft.specialtyContent ?? {});
        setDiagnosis(draft.diagnosis ?? '');
        setIcd10Code(draft.icd10Code ?? '');
        setConclusion(draft.conclusion ?? '');
        setDoctorNotes(draft.doctorNotes ?? '');
        setFollowUpDate(draft.followUpDate ? draft.followUpDate.slice(0, 10) : '');
        setPrescriptions(
          draft.prescription?.items?.length
            ? draft.prescription.items.map((item: any) => ({
                medicineId: String(item.medicine.id),
                medicineKeyword: item.medicine.name,
                quantity: String(item.quantity),
                dosage: item.dosage ?? '',
                frequency: item.frequency ?? '',
                days: String(item.days ?? 1),
                instructions: item.instructions ?? '',
              }))
            : [{ medicineId: '', medicineKeyword: '', quantity: '1', dosage: '', frequency: '', days: '1', instructions: '' }],
        );
        setLastSavedAt(draft.updatedAt ?? draft.submittedAt ?? null);
        setIsDirty(false);
      }
      await loadWarnings(currentId);
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Không thể tải thông tin lượt khám');
    } finally {
      setIsLoading(false);
    }
  }, [loadWarnings, luotKhamId, navigate, showToast, user?.id]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Cảnh báo do hệ thống vừa sinh phải xuất hiện ngay tại hồ sơ bác sĩ đang mở.
  useRealtimeEvent<{ prescriptionId: number }>(
    'prescription.warning_created',
    useCallback(() => {
      void loadWarnings();
    }, [loadWarnings]),
  );

  const payload = useMemo(() => ({
    vitals: {
      bloodPressure: vitals.bloodPressure || null,
      heartRate: vitals.heartRate ? Number(vitals.heartRate) : null,
      temperature: vitals.temperature ? Number(vitals.temperature) : null,
    },
    specialtyContent,
    specialtyData: specialtyContent,
    symptoms,
    diagnosis,
    icd10Code,
    conclusion,
    doctorNotes,
    followUpDate: followUpDate || undefined,
    prescription: prescriptions.filter((p) => p.medicineId).map((p) => ({
      medicineId: Number(p.medicineId),
      quantity: Number(p.quantity),
      dosage: p.dosage,
      frequency: p.frequency,
      days: Number(p.days),
      instructions: p.instructions || undefined,
    })),
  }), [conclusion, diagnosis, doctorNotes, followUpDate, icd10Code, prescriptions, specialtyContent, symptoms, vitals]);
  const latestPayloadRef = useRef(payload);
  latestPayloadRef.current = payload;

  // Chỉ kiểm tra lại an toàn khi nội dung đơn thay đổi, không chờ chu kỳ tự lưu 4 giây.
  const prescriptionSafetyKey = useMemo(
    () => JSON.stringify(payload.prescription.map((item) => ({
      medicineId: item.medicineId,
      quantity: item.quantity,
      dosage: item.dosage,
      instructions: item.instructions ?? '',
    }))),
    [payload.prescription],
  );

  const saveDraft = useCallback(async (silent = false) => {
    const currentVisitId = luotKhamId || visit?.id;
    if (!visit || visit.id !== currentVisitId || !['DA_VAO_PHONG', 'DANG_CHO', 'CHO_KET_QUA'].includes(visit.status)) return false;
    try {
      if (silent) setIsAutoSaving(true);
      // Tuần tự hóa autosave và lưu tay; phản hồi cũ không đánh dấu sạch bản nháp mới.
      const request = saveQueueRef.current.then(() => examinationApi.saveDraft(currentVisitId, payload));
      saveQueueRef.current = request.catch(() => undefined);
      const response = await request;
      if (!mountedRef.current) return true;
      setLastSavedAt(response.data.data?.updatedAt ?? new Date().toISOString());
      setWarnings(response.data.data?.warnings ?? []);
      if (latestPayloadRef.current === payload) {
        setIsDirty(false);
        // Chỉ xác nhận đúng snapshot đã gửi; response cũ không xóa nháp mới đang gõ.
        const local = getLocalDraft(currentVisitId, user?.id);
        if (local) {
          try { localStorage.setItem(getLocalDraftKey(currentVisitId, user?.id), JSON.stringify({ ...local, pending: false })); } catch { /* Bộ nhớ trình duyệt có thể bị khóa. */ }
        }
      }
      if (!silent) showToast(response.data.message || 'Đã lưu nháp hồ sơ khám');
      return true;
    } catch (saveError: unknown) {
      if (!silent) {
        showToast(
          getApiErrorMessage(saveError, 'Có lỗi xảy ra khi lưu bản nháp'),
          'danger',
        );
      }
      return false;
    } finally {
      if (silent) setIsAutoSaving(false);
    }
  }, [luotKhamId, payload, showToast, user?.id, visit]);

  // Lưu đệm localStorage tức thời để chống mất dữ liệu khi mất mạng hoặc F5
  useEffect(() => {
    const currentVisitId = luotKhamId || visit?.id;
    if (!visit || visit.id !== currentVisitId || ['DA_HOAN_TAT', 'DA_HUY'].includes(visit.status)) return;
    saveLocalDraft(currentVisitId, {
      vitals,
      symptoms,
      specialtyContent,
      diagnosis,
      icd10Code,
      conclusion,
      doctorNotes,
      followUpDate,
      prescriptions,
    }, user?.id);
  }, [conclusion, diagnosis, doctorNotes, followUpDate, icd10Code, luotKhamId, prescriptions, specialtyContent, symptoms, user?.id, visit, vitals]);

  // Lắng nghe sự kiện Online/Offline
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      showToast('Đã kết nối lại và đồng bộ dữ liệu khám lên hệ thống', 'success');
      void saveDraft(true);
    };
    const handleOffline = () => {
      setIsOnline(false);
      showToast('Mất kết nối mạng. Dữ liệu đang được lưu tạm trên máy.', 'warning');
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [saveDraft, showToast]);

  useEffect(() => {
    if (!visit || !isDirty || isSubmitting) return undefined;
    const timer = window.setTimeout(() => { void saveDraft(true); }, 4000);
    return () => window.clearTimeout(timer);
  }, [isDirty, isSubmitting, saveDraft, visit]);

  useEffect(() => {
    if (isSubmitting || transitionRef.current) return;
    if (!visit || !luotKhamId || !prescriptionSafetyKey) {
      if (!prescriptionSafetyKey) setWarnings([]);
      return undefined;
    }
    if (safetyCheckKeyRef.current === prescriptionSafetyKey) return undefined;

    // Gửi bản nháp nhẹ sau khi bác sĩ dừng gõ để nhận cảnh báo ngay trong panel bên phải.
    setWarnings([]);
    setIsSafetyChecking(true);
    const timer = window.setTimeout(() => {
      void saveDraft(true)
        .then((saved) => {
          if (saved) safetyCheckKeyRef.current = prescriptionSafetyKey;
        })
        .finally(() => setIsSafetyChecking(false));
    }, 450);
    return () => window.clearTimeout(timer);
  }, [isSubmitting, luotKhamId, prescriptionSafetyKey, saveDraft, visit]);

  const changeWaitingStatus = async (action: 'wait' | 'resume') => {
    if (transitionRef.current || isSubmitting || !visit) return;
    transitionRef.current = true;
    setIsSubmitting(true);
    try {
      // Lưu đúng ID trước khi rời phòng; lỗi lưu nháp thì không chuyển trạng thái.
      if (!await saveDraft(true)) throw new Error('Không lưu được bản nháp; chưa chuyển trạng thái');
      const response = await waitingVisitsApi.transition(visit.id, action);
      if (!mountedRef.current) return;
      showToast(response.message);
      if (action === 'wait') navigate('/bac-si/hang-doi');
      else setVisit((current: typeof visit) => ({ ...current, status: response.data.status }));
    } catch (err: unknown) {
      if (mountedRef.current) showToast(getApiErrorMessage(err, 'Không thể chuyển trạng thái lượt khám'), 'danger');
    } finally { transitionRef.current = false; if (mountedRef.current) setIsSubmitting(false); }
  };

  const handleSave = async (
    status: 'draft' | 'complete',
    confirmWithoutMedicine = false,
  ) => {
    if (!visit) return;
    if (transitionRef.current || isSubmitting) return;
    if (status === 'complete' && visit.status === 'CHO_KET_QUA') {
      showToast('Hãy tiếp tục lượt khám trước khi hoàn tất', 'warning'); return;
    }
    if (status === 'draft') {
      await saveDraft();
      return;
    }
    const missingSymptoms = !symptoms.trim();
    const missingDiagnosis = !diagnosis.trim();
    const missingConclusion = !conclusion.trim();
    if (missingSymptoms || missingDiagnosis || missingConclusion) {
      setCompletionValidation({
        symptoms: missingSymptoms,
        diagnosis: missingDiagnosis,
        conclusion: missingConclusion,
      });
      const missingFields = [
        missingSymptoms ? 'triệu chứng' : '',
        missingDiagnosis ? 'chẩn đoán' : '',
        missingConclusion ? 'kết luận và dặn dò' : '',
      ].filter(Boolean);
      showToast(
        `Vui lòng nhập ${missingFields.join(' và ')} trước khi hoàn tất`,
        'warning',
      );
      const target = missingSymptoms ? symptomsRef.current : missingDiagnosis ? diagnosisRef.current : conclusionRef.current;
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      window.setTimeout(() => target?.focus(), 300);
      return;
    }
    setCompletionValidation({ symptoms: false, diagnosis: false, conclusion: false });
    if (!payload.prescription.length && !confirmWithoutMedicine) {
      setShowCompleteWithoutMedicineModal(true);
      return;
    }
    const hasInvalidPrescription = prescriptions.some(
      (line) => line.medicineId && (!line.dosage.trim() || !line.instructions.trim()),
    );
    if (hasInvalidPrescription) {
      setShowPrescriptionValidation(true);
      showToast(
        'Vui lòng nhập đủ liều dùng và cách dùng cho các thuốc đã chọn',
        'warning',
      );
      return;
    }
    setShowPrescriptionValidation(false);
    setIsSubmitting(true);
    const targetVisitId = luotKhamId || visit.id;
    try {
      const response = await examinationApi.complete(targetVisitId, payload);
      setIsDirty(false);
      clearLocalDraft(targetVisitId, user?.id);
      showToast(response.data.message || 'Đã hoàn tất lượt khám', 'success');
      navigate('/bac-si/hang-doi');
    } catch (error: any) {
      console.error(error);
      const responseData = error?.response?.data;
      let message = responseData?.message;
      if (responseData?.errors && Array.isArray(responseData.errors)) {
        const fieldErrors = responseData.errors
          .map((e: any) => Object.values(e.constraints || {}).join(', '))
          .filter(Boolean)
          .join('; ');
        if (fieldErrors) {
          message = `${message}: ${fieldErrors}`;
        }
      }
      if (Array.isArray(message)) {
        message = message.join(', ');
      }
      showToast(message || 'Có lỗi xảy ra khi hoàn tất hồ sơ', 'danger');
    } finally {
      setIsSubmitting(false);
    }
  };

  const resolveWarning = async (
    warning: PrescriptionWarning,
    status: 'DA_XAC_NHAN' | 'DA_BO_QUA',
    reason?: string,
  ) => {
    const previousWarnings = warnings;
    setWarnings((current) =>
      current.map((item) =>
        item.id === warning.id ? { ...item, status, reason: reason ?? null } : item,
      ),
    );
    setWarningToDismiss(null);
    setDismissReason('');
    try {
      const response = await examinationApi.resolveWarning(warning.id, { status, reason });
      showToast(response.data.message || 'Đã cập nhật cảnh báo');
    } catch (requestError: unknown) {
      setWarnings(previousWarnings);
      showToast(
        getApiErrorMessage(requestError, 'Không thể xử lý cảnh báo'),
        'danger',
      );
    }
  };

  // Chỉ yêu cầu Gemini xếp hạng ứng viên sau khi bác sĩ chủ động bấm xem.
  const loadAiSuggestions = async (warningId: number) => {
    if (!luotKhamId) return;
    setAiSuggestions((current) => {
      const next = { ...current };
      delete next[warningId];
      return next;
    });
    setAiSuggestionMessages((current) => {
      const next = { ...current };
      delete next[warningId];
      return next;
    });
    setExplainingWarningId(warningId);
    try {
      const response = await examinationApi.getWarningAiSuggestions(luotKhamId, warningId);
      setAiSuggestions((current) => ({
        ...current,
        [warningId]: response.data.data,
      }));
      if (response.data.message) {
        showToast(
          response.data.message,
          response.data.data?.status === 'NO_CANDIDATE' ? 'warning' : 'success',
        );
      }
    } catch (requestError: unknown) {
      const message = getApiErrorMessage(
        requestError,
        'Không thể tải gợi ý AI lúc này.',
      );
      setAiSuggestionMessages((current) => ({ ...current, [warningId]: message }));
      showToast(message, 'danger');
    } finally {
      setExplainingWarningId(null);
    }
  };

  if (isLoading) {
    return (
      <div className="doctor-page doctor-panel doctor-coming-soon">
        <div>
          <div className="spinner-border text-primary mb-3" role="status" />
          <div>Đang tải thông tin bệnh nhân...</div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="doctor-page doctor-panel doctor-coming-soon">
        <div>
          <span className="material-symbols-outlined text-danger fs-1">
            error
          </span>
          <p className="text-danger mt-2">{error}</p>
          <button className="btn btn-outline-primary" onClick={() => void reload()}>
            Thử lại
          </button>
        </div>
      </div>
    );
  }

  if (!visit) {
    return (
      <div className="doctor-page doctor-panel doctor-coming-soon">
        <div>
          <span className="material-symbols-outlined text-primary fs-1">stethoscope</span>
          <h1 className="h4 fw-bold mt-2">Chưa chọn bệnh nhân để khám</h1>
          <p className="text-secondary">
            Hãy vào Hàng đợi, gọi bệnh nhân và bấm "Vào phòng khám".
          </p>
          <button className="btn btn-primary" onClick={() => navigate('/bac-si/hang-doi')}>
            Mở hàng đợi
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="medicine-inventory admin-crud-page doctor-page doctor-examination-page">
      <div className="admin-crud-heading">
        <div className="w-100">
          <p className="admin-management-eyebrow">Phiếu khám điện tử</p>
          <div className="d-flex align-items-center justify-content-between">
            <h1>KHÁM BỆNH</h1>
            <span className="badge text-bg-info">
              {visit.status === 'CHO_KET_QUA' ? 'Chờ kết quả' : visit.status === 'DA_VAO_PHONG' ? 'Đang khám' : visit.status}
            </span>
          </div>
          <p className="admin-management-description">
            Ghi nhận sinh hiệu, chẩn đoán và chỉ định cho bệnh nhân.
          </p>
        </div>
      </div>

      <div className="doctor-exam-shell">
        <WaitingVisitsPanel />
        <div className="d-flex gap-2 align-items-center justify-content-end doctor-exam-status-bar mb-3">
          {visit.status === 'DA_VAO_PHONG' && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={isSubmitting}
              onClick={() => void changeWaitingStatus('wait')}
            >
              <span className="material-symbols-outlined" style={{ fontSize: 18 }}>hourglass_top</span>
              Lưu nháp và chờ kết quả
            </button>
          )}
          {visit.status === 'CHO_KET_QUA' && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={isSubmitting}
              onClick={() => void changeWaitingStatus('resume')}
            >
              <span className="material-symbols-outlined" style={{ fontSize: 18 }}>play_arrow</span>
              Tiếp tục lượt khám
            </button>
          )}
        </div>
        {!isOnline && (
          <div className="alert alert-warning d-flex align-items-center gap-2 mb-3 shadow-sm w-100">
            <span className="material-symbols-outlined">wifi_off</span>
            <div>
              <strong>Đang mất kết nối mạng.</strong> Dữ liệu khám đang được tự động lưu tạm trên máy của bạn và sẽ đồng bộ lại ngay khi có mạng.
            </div>
          </div>
        )}
        <form className="doctor-panel overflow-hidden" onSubmit={(event) => event.preventDefault()} onChange={() => setIsDirty(true)}>
          <fieldset disabled={isSubmitting || ['DA_HOAN_TAT', 'DA_HUY'].includes(visit.status)} style={{ display: 'contents' }}>
          <section className="doctor-exam-patient-bar">
            <div className="doctor-patient__avatar">
              {visit.patient.fullName.split(' ').slice(-2).map((part: string) => part[0]).join('')}
            </div>
            <div>
              <div className="small text-secondary">BỆNH NHÂN ĐANG KHÁM</div>
              <strong>{visit.patient.fullName}</strong>
              <div className="small text-secondary">
                {visit.patient.code} · {visit.patient.phoneNumber}
              </div>
            </div>
          </section>
          {/* DỊ ỨNG BỆNH NHÂN */}
          <section className={`doctor-patient-allergies ${visit.patient.allergies?.length ? 'doctor-patient-allergies--has-data' : ''}`} aria-live="polite">
            <span className="material-symbols-outlined">health_and_safety</span>
            <div>
              <strong>{visit.patient.allergies?.length ? 'Dị ứng đã ghi nhận' : 'Chưa ghi nhận dị ứng'}</strong>
              {visit.patient.allergies?.length ? (
                <ul>
                  {visit.patient.allergies.map((allergy: any) => (
                    <li key={allergy.id}>
                      <b>{allergy.agent}</b>
                      {allergy.reaction ? ` — ${allergy.reaction}` : ''}
                      <small>{allergy.confirmationStatus === 'DA_XAC_NHAN' ? 'Đã xác nhận y tế' : 'Cần xác nhận lại với bệnh nhân'}</small>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>Hỏi lại bệnh nhân về tiền sử dị ứng trước khi kê đơn. Không xem đây là xác nhận không dị ứng.</p>
              )}
            </div>
          </section>
          <section className="doctor-form-section">
            <h2>Thông tin khám và sinh hiệu</h2>
            <div className="row g-3">
              <div className="col-md-4">
                <label className="form-label">Huyết áp (mmHg)</label>
                <input className="form-control" placeholder="120/80" value={vitals.bloodPressure} onChange={(e) => setVitals({...vitals, bloodPressure: e.target.value})} />
              </div>
              <div className="col-md-4">
                <label className="form-label">Nhịp tim (BPM)</label>
                <input className="form-control" type="number" placeholder="75" value={vitals.heartRate} onChange={(e) => setVitals({...vitals, heartRate: e.target.value})} />
              </div>
              <div className="col-md-4">
                <label className="form-label">Nhiệt độ (°C)</label>
                <input
                  className="form-control"
                  type="number"
                  step="0.1"
                  placeholder="36.8"
                  value={vitals.temperature} onChange={(e) => setVitals({...vitals, temperature: e.target.value})}
                />
              </div>
              <div className="col-12">
                <label className="form-label">Triệu chứng lâm sàng <span className="text-danger">*</span></label>
                <textarea 
                  ref={symptomsRef}
                  className={`form-control ${completionValidation.symptoms ? 'is-invalid' : ''}`}
                  rows={3} 
                  value={symptoms} 
                  onChange={(e) => setSymptoms(e.target.value)} 
                />
                {completionValidation.symptoms && (
                  <div className="invalid-feedback">Vui lòng nhập triệu chứng lâm sàng.</div>
                )}
              </div>
            </div>
          </section>

          <KhamChuyenKhoa
            maChuyenKhoa={visit.specialty?.code}
            value={specialtyContent}
            onChange={setSpecialtyContent}
          />

          <section className="doctor-form-section">
            <h2>Chẩn đoán</h2>
            <div className="row g-3">
              <div className="col-md-6">
                <label className="form-label">
                  Chẩn đoán chính <span className="text-danger">*</span>
                </label>
                <input
                  ref={diagnosisRef}
                  className={`form-control ${completionValidation.diagnosis ? 'is-invalid' : ''}`}
                  placeholder="Nhập chẩn đoán..."
                  value={diagnosis}
                  onChange={(e) => {
                    setDiagnosis(e.target.value);
                    if (completionValidation.diagnosis) {
                      setCompletionValidation((current) => ({ ...current, diagnosis: false }));
                    }
                  }}
                />
                {completionValidation.diagnosis ? (
                  <div className="invalid-feedback">Vui lòng nhập chẩn đoán chính.</div>
                ) : null}
              </div>
              <div className="col-md-6">
                <label className="form-label">Mã ICD-10</label>
                <input className="form-control" placeholder="Ví dụ: J02.9" value={icd10Code} onChange={(e) => setIcd10Code(e.target.value)} />
              </div>
              <div className="col-12">
                <label className="form-label">Ghi chú chẩn đoán</label>
                <textarea className="form-control" rows={3} value={doctorNotes} onChange={(e) => setDoctorNotes(e.target.value)} />
              </div>
            </div>
          </section>

          {visit.id === activeVisitId && (
            <ServiceOrdersPanel visitId={visit.id} visitStatus={visit.status} patientName={visit.patient.fullName} disabled={isSubmitting} />
          )}

          <section className="doctor-form-section">
            <h2 className="d-flex align-items-center gap-1">
              Kết luận và dặn dò <span className="text-danger">*</span>
            </h2>
            <textarea
              ref={conclusionRef}
              className={`form-control mb-3 ${completionValidation.conclusion ? 'is-invalid' : ''}`}
              rows={4}
              placeholder="Kết luận, hướng dẫn theo dõi và lưu ý cho bệnh nhân..."
              value={conclusion}
              onChange={(e) => {
                setConclusion(e.target.value);
                if (completionValidation.conclusion) {
                  setCompletionValidation((current) => ({ ...current, conclusion: false }));
                }
              }}
            />
            {completionValidation.conclusion ? (
              <div className="invalid-feedback d-block mt-n2 mb-3">
                Vui lòng nhập kết luận và dặn dò cho bệnh nhân.
              </div>
            ) : null}
            <label className="form-label" htmlFor="follow-up-date-display">Ngày tái khám</label>
            <div className="input-group position-relative" style={{ maxWidth: 240 }}>
              <input
                id="follow-up-date-display"
                className="form-control"
                type="text"
                placeholder="dd/mm/yyyy"
                readOnly
                value={formatVietnameseDate(followUpDate)}
                onClick={openFollowUpDatePicker}
              />
              <button
                className="btn btn-outline-secondary"
                type="button"
                aria-label="Chọn ngày tái khám"
                onClick={openFollowUpDatePicker}
              >
                <span className="material-symbols-outlined">calendar_month</span>
              </button>
              <input
                ref={followUpDatePickerRef}
                className="position-absolute opacity-0"
                style={{ width: 1, height: 1, pointerEvents: 'none' }}
                type="date"
                value={followUpDate}
                onChange={(event) => setFollowUpDate(event.target.value)}
                tabIndex={-1}
                aria-hidden="true"
              />
            </div>
          </section>

          <section className="doctor-form-section">
            <div className="d-flex align-items-center justify-content-between gap-3 mb-3">
              <div>
                <h2 className="mb-1">Kê đơn thuốc</h2>
                <p className="text-secondary mb-0">
                  Chọn thuốc, số lượng và hướng dẫn sử dụng cho bệnh nhân.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() =>
                  setPrescriptions((current) => [
                    ...current,
                    { medicineId: '', medicineKeyword: '', quantity: '1', dosage: '', frequency: '', days: '1', instructions: '' },
                  ])
                }
              >
                <span className="material-symbols-outlined me-1">add</span>
                Thêm thuốc
              </button>
            </div>
            <div className="d-grid gap-3">
              {prescriptions.map((item, index) => (
                <div className="border rounded-3 p-3" key={index}>
                  <div className="row g-3 align-items-start">
                    <div className="col-lg-12">
                      <label className="form-label">Thuốc</label>
                      <div className="position-relative">
                        <div className="input-group">
                          <span className="input-group-text"><span className="material-symbols-outlined">search</span></span>
                          <input
                            className="form-control"
                            required
                            value={item.medicineKeyword}
                            placeholder="Gõ tên thuốc hoặc hoạt chất để tìm..."
                            onFocus={() => {
                              setActivePrescriptionIndex(index);
                              setMedicineSearch(item.medicineKeyword);
                            }}
                            onChange={(event) => {
                              const keyword = event.target.value;
                              setMedicineSearch(keyword);
                              setActivePrescriptionIndex(index);
                              setPrescriptions((current) => current.map((row, rowIndex) => rowIndex === index
                                ? { ...row, medicineKeyword: keyword, medicineId: '' }
                                : row));
                            }}
                            onBlur={() => window.setTimeout(() => setActivePrescriptionIndex(null), 150)}
                          />
                        </div>
                        {activePrescriptionIndex === index && medicineSearch.trim() && (
                          <div className="list-group position-absolute w-100 shadow-sm" style={{ zIndex: 20, maxHeight: 260, overflowY: 'auto' }}>
                            {isMedicineLoading && <div className="list-group-item text-secondary">Đang tìm thuốc...</div>}
                            {!isMedicineLoading && medicineError && <div className="list-group-item text-danger">{medicineError}</div>}
                            {!isMedicineLoading && !medicineError && medicines.length === 0 && <div className="list-group-item text-secondary">Không tìm thấy thuốc phù hợp.</div>}
                            {!isMedicineLoading && medicines.map((medicine) => {
                              const outOfStock = medicine.soLuongTon <= 0;
                              return <button key={medicine.id} type="button" className="list-group-item list-group-item-action" disabled={outOfStock} onMouseDown={(event) => event.preventDefault()} onClick={() => {
                                setPrescriptions((current) => current.map((row, rowIndex) => rowIndex === index
                                  ? { ...row, medicineId: String(medicine.id), medicineKeyword: medicine.tenThuoc }
                                  : row));
                                setMedicineSearch('');
                                setActivePrescriptionIndex(null);
                              }}>
                                <strong>{medicine.tenThuoc}</strong>
                                <small className="d-block text-secondary">{medicine.hoatChat || 'Chưa cập nhật hoạt chất'} · {medicine.donViTinh} · Tồn: {medicine.soLuongTon} {medicine.donViTinh}{outOfStock ? ' · Hết hàng' : ''}</small>
                              </button>;
                            })}
                          </div>
                        )}
                      </div>
                      {item.medicineId && <small className="text-success d-block mt-1">Đã chọn thuốc trong kho.</small>}
                    </div>
                    <div className="col-sm-4 col-lg-2">
                      <label className="form-label">Số lượng</label>
                      <input
                        className="form-control"
                        min="1"
                        type="number"
                        value={item.quantity}
                        onChange={(event) =>
                          setPrescriptions((current) =>
                            current.map((row, rowIndex) =>
                              rowIndex === index
                                ? { ...row, quantity: event.target.value }
                                : row,
                            ),
                          )
                        }
                      />
                    </div>
                    <div className="col-sm-4 col-lg-2">
                      <label className="form-label">Số ngày</label>
                      <input
                        className="form-control"
                        min="1"
                        type="number"
                        value={item.days}
                        onChange={(event) =>
                          setPrescriptions((current) =>
                            current.map((row, rowIndex) =>
                              rowIndex === index
                                ? { ...row, days: event.target.value }
                                : row,
                            ),
                          )
                        }
                      />
                    </div>
                    <div className="col-sm-4 col-lg-3">
                      <label className="form-label">
                        Liều dùng {item.medicineId && <span className="text-danger">*</span>}
                      </label>
                      <input
                        className={`form-control ${showPrescriptionValidation && item.medicineId && !item.dosage.trim() ? 'is-invalid' : ''}`}
                        placeholder="Ví dụ: 1 viên"
                        value={item.dosage}
                        onChange={(event) =>
                          setPrescriptions((current) =>
                            current.map((row, rowIndex) =>
                              rowIndex === index
                                ? { ...row, dosage: event.target.value }
                                : row,
                            ),
                          )
                        }
                      />
                      {showPrescriptionValidation && item.medicineId && !item.dosage.trim() && (
                        <div className="invalid-feedback">Vui lòng nhập liều dùng.</div>
                      )}
                    </div>
                    <div className="col-sm-4 col-lg-3">
                      <label className="form-label">Tần suất</label>
                      <input
                        className="form-control"
                        placeholder="Ví dụ: 2 lần/ngày"
                        value={item.frequency}
                        onChange={(event) =>
                          setPrescriptions((current) =>
                            current.map((row, rowIndex) =>
                              rowIndex === index
                                ? { ...row, frequency: event.target.value }
                                : row,
                            ),
                          )
                        }
                      />
                    </div>
                    <div className="col-sm-8 col-lg-12">
                      <label className="form-label">
                        Cách dùng / Chỉ dẫn thêm {item.medicineId && <span className="text-danger">*</span>}
                      </label>
                      <input
                        className={`form-control ${showPrescriptionValidation && item.medicineId && !item.instructions.trim() ? 'is-invalid' : ''}`}
                        placeholder="Ví dụ: Uống sau ăn"
                        value={item.instructions}
                        onChange={(event) =>
                          setPrescriptions((current) =>
                            current.map((row, rowIndex) =>
                              rowIndex === index
                                ? { ...row, instructions: event.target.value }
                                : row,
                            ),
                          )
                        }
                      />
                      {showPrescriptionValidation && item.medicineId && !item.instructions.trim() && (
                        <div className="invalid-feedback">Vui lòng nhập cách dùng.</div>
                      )}
                    </div>
                    <div className="col-lg-1 text-end">
                      <button
                        type="button"
                        className="btn btn-danger text-white d-inline-flex align-items-center gap-1"
                        disabled={prescriptions.length === 1}
                        onClick={() =>
                          setPrescriptions((current) =>
                            current.filter((_, rowIndex) => rowIndex !== index),
                          )
                        }
                        title="Bỏ thuốc"
                      >
                        <span className="material-symbols-outlined" style={{ fontSize: 18 }}>delete</span>
                        Xóa
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <div className="d-flex flex-wrap justify-content-end gap-2 p-3 bg-light">
            <button
              type="button"
              className="btn btn-outline-secondary"
              disabled={isSubmitting}
              onClick={() => void handleSave('draft')}
            >
              Lưu nháp
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={isSubmitting || visit.status === 'CHO_KET_QUA'}
              onClick={() => void handleSave('complete')}
            >
              {isSubmitting
                ? 'Đang lưu...'
                : payload.prescription.length > 0
                ? 'Hoàn tất khám & chuyển Dược'
                : 'Hoàn tất khám & chuyển Thu ngân'}
            </button>
          </div>
          </fieldset>
        </form>

        <aside className="doctor-exam-aside">
          <div className="doctor-patient-summary">
            <div className="small opacity-75 mb-2">BỆNH NHÂN ĐANG KHÁM</div>
            <h2 className="h5 fw-bold">{visit.patient.fullName}</h2>
            <div className="opacity-75">{visit.patient.code}</div>
            <hr className="border-light opacity-25" />
            <div className="small opacity-75">Lý do khám</div>
            <div className="mt-1">
              {visit.reason || 'Chưa ghi nhận'}
            </div>
            <div className="small opacity-75 mt-3">Liên hệ</div>
            <div className="mt-1">{visit.patient.phoneNumber}</div>
          </div>
          <section className="doctor-safety-panel mt-3" aria-live="polite">
            <div className="doctor-safety-panel__header">
              <div>
                <div className="doctor-safety-panel__eyebrow">KIỂM TRA ĐƠN</div>
                <h2>Cảnh báo an toàn</h2>
              </div>
              {isSafetyChecking && <span className="doctor-safety-panel__loading">Đang kiểm tra...</span>}
            </div>
            {warnings.length === 0 && !isSafetyChecking && (
              <div className="doctor-safety-panel__empty">
                <span className="material-symbols-outlined">verified_user</span>
                Chưa phát hiện cảnh báo an toàn trong đơn thuốc.
              </div>
            )}
            <div className="doctor-safety-panel__list">
              {warnings.map((warning) => {
                const isAllergy = warning.type === 'DI_UNG_THUOC';
                const severityTone =
                  warning.severity === 'NGHIEM_TRONG'
                    ? 'critical'
                    : warning.severity === 'CAN_THAN'
                      ? 'caution'
                      : 'info';
                const severityLabel =
                  warning.severity === 'NGHIEM_TRONG'
                    ? 'Nghiêm trọng'
                    : warning.severity === 'CAN_THAN'
                      ? 'Cần thận trọng'
                      : 'Thông tin';
                const isReasonRequired = warning.severity === 'NGHIEM_TRONG';
                const pending = warning.status === 'CHO_XU_LY';
                const isIgnoring = warningToDismiss?.id === warning.id;
                const isAnalyzing = explainingWarningId === warning.id;
                const aiResult = aiSuggestions[warning.id];
                const aiMessage = aiSuggestionMessages[warning.id];
                return (
                  <div className="doctor-warning-group" key={warning.id}>
                    <article className={`doctor-safety-alert doctor-safety-alert--${severityTone}`}>
                      <div className="doctor-safety-alert__icon">
                        <span className="material-symbols-outlined">
                          {warning.severity === 'NGHIEM_TRONG' ? 'warning' : 'info'}
                        </span>
                      </div>
                      <div className="doctor-safety-alert__body">
                        <strong>
                          {isAllergy ? 'Cảnh báo dị ứng đã ghi nhận' : warning.title}
                        </strong>
                        {isAllergy ? (
                          <dl className="doctor-allergy-facts">
                            <div><dt>Dị ứng</dt><dd>{warning.allergyName || 'Chưa xác định tác nhân'}</dd></div>
                            <div><dt>Thuốc đang kê</dt><dd>{warning.medicineName || 'Chưa xác định thuốc'}</dd></div>
                            <div><dt>Hoạt chất xung đột</dt><dd>{warning.conflictingIngredientName || warning.ingredientName || 'Trùng trực tiếp theo tên thuốc'}</dd></div>
                            <div><dt>Mức độ</dt><dd>{severityLabel}</dd></div>
                          </dl>
                        ) : (
                          <dl className="doctor-allergy-facts">
                            {warning.medicineName && (
                              <div><dt>Thuốc liên quan</dt><dd>{warning.medicineName}</dd></div>
                            )}
                            {warning.ingredientName && (
                              <div><dt>Hoạt chất</dt><dd>{warning.ingredientName}</dd></div>
                            )}
                            <div><dt>Mức độ</dt><dd>{severityLabel}</dd></div>
                          </dl>
                        )}
                        <p>{warning.content}</p>
                        {isAllergy && warning.allergyReaction && (
                          <small>Phản ứng đã ghi nhận: {warning.allergyReaction}</small>
                        )}
                        {!isAllergy && warning.recommendation && (
                          <small>Khuyến nghị: {warning.recommendation}</small>
                        )}
                        {isAllergy && (
                          <div className="doctor-safety-alert__actions">
                            <button
                              type="button"
                              className="btn btn-sm btn-outline-dark"
                              disabled={isAnalyzing}
                              onClick={() => void loadAiSuggestions(warning.id)}
                            >
                              {isAnalyzing ? 'Đang phân tích...' : 'Xem gợi ý AI'}
                            </button>
                          </div>
                        )}
                        {pending && !isIgnoring && (
                          <div className="doctor-safety-alert__actions">
                            <button type="button" className="btn btn-sm doctor-warning-ack-button" onClick={() => void resolveWarning(warning, 'DA_XAC_NHAN')}>Đã xem</button>
                            <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => { setWarningToDismiss(warning); setDismissReason(''); }}>Bỏ qua</button>
                          </div>
                        )}
                        {pending && isIgnoring && (
                          <div className="doctor-safety-alert__resolve">
                            <label>
                              Lý do bỏ qua {isReasonRequired && <span className="text-danger">*</span>}
                            </label>
                            <textarea
                              className="form-control form-control-sm"
                              rows={2}
                              value={dismissReason}
                              onChange={(event) => setDismissReason(event.target.value)}
                              placeholder={isReasonRequired ? 'Nhập lý do xử lý cảnh báo...' : 'Nhập lý do (không bắt buộc)...'}
                            />
                            <div className="d-flex gap-2 mt-2">
                              <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => { setWarningToDismiss(null); setDismissReason(''); }}>Hủy</button>
                              <button type="button" className="btn btn-sm btn-outline-danger" disabled={isReasonRequired && !dismissReason.trim()} onClick={() => void resolveWarning(warning, 'DA_BO_QUA', dismissReason)}>Xác nhận bỏ qua</button>
                            </div>
                          </div>
                        )}
                        {!pending && <span className={`doctor-safety-alert__status doctor-safety-alert__status--${warning.status === 'DA_BO_QUA' ? 'skipped' : 'confirmed'}`}>{warning.status === 'DA_BO_QUA' ? 'Đã bỏ qua' : 'Đã xác nhận'}</span>}
                      </div>
                    </article>

                    {isAllergy && (isAnalyzing || aiResult || aiMessage) && (
                      <article className="doctor-ai-card">
                        <div className="doctor-ai-suggestions__heading">
                          <span className="material-symbols-outlined">auto_awesome</span>
                          <strong>Gợi ý thuốc thay thế từ Gemini</strong>
                        </div>
                        {isAnalyzing && (
                          <div className="doctor-ai-card__loading">
                            <span className="spinner-border spinner-border-sm" aria-hidden="true" />
                            Đang phân tích dữ liệu khám và thuốc an toàn...
                          </div>
                        )}
                        {aiMessage && <p className="doctor-ai-card__message doctor-ai-card__message--error">{aiMessage}</p>}
                        {aiResult?.status === 'NO_CANDIDATE' && (
                          <p className="doctor-ai-card__message">Chưa tìm thấy thuốc thay thế phù hợp trong dữ liệu hệ thống.</p>
                        )}
                        {aiResult?.status === 'SUCCESS' && (
                          <ol className="doctor-ai-suggestions__list">
                            {aiResult.suggestions.map((suggestion) => (
                              <li key={suggestion.medicineId}>
                                <div><strong>{suggestion.medicineName}</strong><span>{suggestion.unit} · tồn {suggestion.availableQuantity}</span></div>
                                <p>{suggestion.reason}</p>
                              </li>
                            ))}
                          </ol>
                        )}
                        <small className="doctor-ai-suggestions__notice">Thông tin tham khảo cho bác sĩ. AI không tự thay đổi đơn thuốc.</small>
                      </article>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </aside>
      </div>

      {showCompleteWithoutMedicineModal && (
        <div className="modal d-block" role="dialog" style={{ backgroundColor: 'rgba(15, 23, 42, 0.45)' }}>
          <div className="modal-dialog modal-dialog-centered"><div className="modal-content">
            <div className="modal-header"><h2 className="modal-title fs-5">Hoàn tất khi chưa kê thuốc</h2><button type="button" className="btn-close" onClick={() => setShowCompleteWithoutMedicineModal(false)} /></div>
            <div className="modal-body">Bạn xác nhận hoàn tất lượt khám không kê đơn thuốc? Hồ sơ sẽ được hoàn tất và chuyển thông tin thanh toán đến Thu ngân.</div>
            <div className="modal-footer"><button type="button" className="btn btn-outline-secondary" onClick={() => setShowCompleteWithoutMedicineModal(false)}>Quay lại</button><button type="button" className="btn btn-primary" onClick={() => { setShowCompleteWithoutMedicineModal(false); void handleSave('complete', true); }}>Hoàn tất khám</button></div>
          </div></div>
        </div>
      )}

    </div>
  );
}
