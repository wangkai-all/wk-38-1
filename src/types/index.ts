// ==========================================
// 通用类型定义
// ==========================================

export type ID = string;

export interface DateRange {
  start: Date;
  end: Date;
}

export interface GPS {
  lat: number;
  lng: number;
}

export type Status = 'ACTIVE' | 'INACTIVE';

// ==========================================
// 标签系统
// ==========================================

export type TagCategory = 'POSITION' | 'SKILL' | 'LANGUAGE';

export interface Tag {
  id: ID;
  name: string;
  category: TagCategory;
  level?: number;
  description: string;
  isRequired: boolean;
  weight: number;
  status: Status;
  createdAt: Date;
  updatedAt: Date;
}

export interface VolunteerTag {
  id: ID;
  volunteerId: ID;
  tagId: ID;
  verified: boolean;
  verifiedAt?: Date;
  verifiedBy?: ID;
  expireAt?: Date;
  documentId?: ID;
}

// ==========================================
// 志愿者
// ==========================================

export type Gender = 'MALE' | 'FEMALE' | 'OTHER';
export type VolunteerStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'BLACKLISTED';
export type AuditStatus = 'PENDING' | 'FIRST_AUDIT' | 'SECOND_AUDIT' | 'FINAL_AUDIT' | 'REJECTED' | 'APPROVED';

export interface VolunteerStats {
  attendanceRate: number;
  avgRating: number;
  avgResponseTime: number;
  totalShifts: number;
  totalHours: number;
}

export interface Volunteer {
  id: ID;
  name: string;
  gender: Gender;
  idCard: string;
  phone: string;
  email: string;
  birthDate: Date;
  politicalStatus?: string;
  organization: string;
  studentId?: string;
  employeeId?: string;
  healthStatus?: string;
  medicalHistory?: string;
  address?: string;
  emergencyContact: string;
  emergencyPhone: string;
  positionTags: ID[];
  skillTags: ID[];
  languageTags: ID[];
  tags: VolunteerTag[];
  availableDates: DateRange[];
  preferredShifts: ID[];
  preferredVenues: ID[];
  auditStatus: AuditStatus;
  status: VolunteerStatus;
  creditScore: number;
  isBlacklisted: boolean;
  blacklistReason?: string;
  stats?: VolunteerStats;
  avatarUrl?: string;
  createdAt: Date;
  updatedAt: Date;
}

// ==========================================
// 馆区与岗位
// ==========================================

export interface Venue {
  id: ID;
  name: string;
  code: string;
  location: string;
  gps: GPS;
  capacity: number;
  eventId: ID;
  parentId?: ID;
  sortOrder: number;
  status: Status;
}

export interface Position {
  id: ID;
  name: string;
  venueId: ID;
  description: string;
  requiredTags: ID[];
  preferredTags: ID[];
  responsibilities: string[];
  equipment: string[];
  sortOrder: number;
  status: Status;
}

// ==========================================
// 班次与排班
// ==========================================

export type ShiftType = 'MORNING' | 'AFTERNOON' | 'EVENING' | 'FULL_DAY' | 'MOBILE';
export type ShiftStatus = 'DRAFT' | 'PUBLISHED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';

export interface Shift {
  id: ID;
  positionId: ID;
  venueId: ID;
  eventId: ID;
  name: string;
  date: Date;
  startTime: Date;
  endTime: Date;
  duration: number;
  requiredHeadcount: number;
  assignedHeadcount: number;
  shiftType: ShiftType;
  allowCrossVenue: boolean;
  maxContinuousShifts: number;
  minRestHours: number;
  status: ShiftStatus;
  createdBy: ID;
}

export type AssignmentSource = 'AUTO' | 'MANUAL' | 'SUBSTITUTION';
export type AssignmentStatus = 'PENDING' | 'CONFIRMED' | 'DECLINED' | 'CHECKED_IN' | 'CHECKED_OUT' | 'NO_SHOW' | 'SUBSTITUTED' | 'CANCELLED';

export interface ShiftAssignment {
  id: ID;
  shiftId: ID;
  shift?: Shift;
  volunteerId: ID;
  positionId: ID;
  venueId: ID;
  source: AssignmentSource;
  status: AssignmentStatus;
  confirmedAt?: Date;
  declinedReason?: string;
  checkInTime?: Date;
  checkOutTime?: Date;
  actualHours?: number;
  substitutedBy?: ID;
  substitutedFor?: ID;
  substitutionTaskId?: ID;
  conflictWarnings?: Conflict[];
  createdAt: Date;
  updatedAt: Date;
}

// ==========================================
// 冲突检测
// ==========================================

export type ConflictType = 'TIME_OVERLAP' | 'VENUE_COMMUTE' | 'CONTINUOUS_FATIGUE' | 'REST_INSUFFICIENT' | 'DAILY_HOURS_EXCEEDED';
export type ConflictSeverity = 'HIGH' | 'MEDIUM' | 'LOW';

export interface Conflict {
  type: ConflictType;
  severity: ConflictSeverity;
  message: string;
  details: {
    shift1?: ID;
    shift2?: ID;
    overlapMinutes?: number;
    commuteTime?: number;
    availableTime?: number;
  };
}

export interface ConflictCheckResult {
  hasConflict: boolean;
  conflicts: Conflict[];
}

// ==========================================
// 签到与工时
// ==========================================

export type CheckInType = 'CHECK_IN' | 'CHECK_OUT' | 'TEMP_CHECK';
export type CheckInStatus = 'NORMAL' | 'EARLY' | 'LATE' | 'ABNORMAL' | 'MANUAL';
export type SyncStatus = 'SYNCED' | 'PENDING' | 'FAILED';

export interface CheckInSecurityCheck {
  nfcSignatureValid: boolean;
  tokenValid: boolean;
  deviceKeyValid: boolean;
  deviceLocationValid: boolean;
  timestampValid: boolean;
  timeWindowValid: boolean;
  frequencyValid: boolean;
  pass: boolean;
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  riskMessage?: string;
}

export interface CheckInRecord {
  id: ID;
  volunteerId: ID;
  shiftAssignmentId: ID;
  shiftId: ID;
  venueId: ID;
  positionId: ID;
  type: CheckInType;
  terminalId: ID;
  nfcTagId: string;
  checkInTime: Date;
  gps: GPS;
  locationAccuracy: number;
  securityCheck: CheckInSecurityCheck;
  status: CheckInStatus;
  abnormalReason?: string;
  correctedBy?: ID;
  correctedAt?: Date;
  syncStatus: SyncStatus;
  syncRetryCount: number;
}

export type TimeSegmentType = 'WORK' | 'REST' | 'OVERTIME';
export type WorkHourStatus = 'DRAFT' | 'CONFIRMED' | 'AUDITED';
export type ExceptionType = 'MISSING_CHECK_IN' | 'MISSING_CHECK_OUT' | 'ABNORMAL_HOURS';

export interface TimeSegment {
  startTime: Date;
  endTime: Date;
  type: TimeSegmentType;
  hours: number;
}

export interface WorkHourRecord {
  id: ID;
  volunteerId: ID;
  shiftAssignmentId: ID;
  shiftId: ID;
  date: Date;
  checkInTime?: Date;
  checkOutTime?: Date;
  scheduledHours: number;
  actualHours: number;
  overtimeHours: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  timeSegments: TimeSegment[];
  status: WorkHourStatus;
  hasException: boolean;
  exceptionType?: ExceptionType;
  exceptionNote?: string;
  auditedBy?: ID;
  auditedAt?: Date;
}

// ==========================================
// 培训
// ==========================================

export type TrainingType = 'GENERAL' | 'POSITION' | 'SPECIAL';
export type TrainingStatus = 'DRAFT' | 'PUBLISHED' | 'ONGOING' | 'COMPLETED' | 'CANCELLED';
export type ExamType = 'ONLINE' | 'OFFLINE' | 'NONE';
export type TrainingRegistrationStatus = 'REGISTERED' | 'CHECKED_IN' | 'WAITLISTED' | 'CANCELLED' | 'NO_SHOW' | 'COMPLETED';

export interface Training {
  id: ID;
  name: string;
  type: TrainingType;
  description: string;
  venueId?: ID;
  location: string;
  startTime: Date;
  endTime: Date;
  capacity: number;
  waitlistCapacity: number;
  instructor: string;
  checkinStartOffset: number;
  checkinEndOffset: number;
  autoReleaseOffset: number;
  examType: ExamType;
  passScore: number;
  grantedTags: ID[];
  materials: string[];
  status: TrainingStatus;
  createdBy: ID;
}

export interface TrainingRegistration {
  id: ID;
  trainingId: ID;
  volunteerId: ID;
  status: TrainingRegistrationStatus;
  checkinTime?: Date;
  placeOccupied: boolean;
  examScore?: number;
  isPassed?: boolean;
  completedAt?: Date;
  waitlistPosition?: number;
}

// ==========================================
// 替补系统
// ==========================================

export type SubstitutionTriggerReason = 'CONFIRM_TIMEOUT' | 'VOLUNTEER_DECLINED' | 'CHECKIN_TIMEOUT' | 'LEAVE_REQUEST' | 'EARLY_LEAVE' | 'MANUAL';
export type SubstitutionTaskStatus = 'PENDING' | 'NOTIFYING' | 'WAITING_RESPONSE' | 'SUCCESS' | 'FAILED' | 'CANCELLED';
export type SubstitutionUrgency = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type SubstitutionResponse = 'ACCEPTED' | 'DECLINED' | 'TIMEOUT';
export type NotificationChannel = 'PUSH' | 'SMS' | 'PHONE' | 'EMAIL';
export type NotificationStatus = 'SENDING' | 'SENT' | 'DELIVERED' | 'READ' | 'RESPONDED' | 'FAILED';

export interface SubstitutionFilter {
  shiftId?: ID;
  positionId?: ID;
  venueId?: ID;
  requiredTagIds?: ID[];
  minCreditScore?: number;
  excludeVolunteerIds?: ID[];
  startDate?: Date;
  endDate?: Date;
}

export interface SubstituteCandidate {
  volunteerId: ID;
  volunteer: Volunteer;
  matchScore: number;
  tagMatchScore: number;
  historyScore: number;
  locationScore: number;
  balanceScore: number;
  isAvailable: boolean;
  conflictInfo?: Conflict[];
  estimatedResponseTime: number;
  priority: number;
}

export interface SubstitutionTask {
  id: ID;
  shiftId: ID;
  shiftAssignmentId?: ID;
  originalVolunteerId: ID;
  triggerReason: SubstitutionTriggerReason;
  candidates: SubstituteCandidate[];
  currentCandidateIndex: number;
  status: SubstitutionTaskStatus;
  currentNotificationId?: ID;
  notificationHistory: SubstitutionNotification[];
  acceptedVolunteerId?: ID;
  newAssignmentId?: ID;
  timeoutSeconds: number;
  maxAttempts: number;
  urgency: SubstitutionUrgency;
  startTime: Date;
  endTime?: Date;
  failureReason?: string;
}

export interface SubstitutionNotification {
  id: ID;
  taskId: ID;
  volunteerId: ID;
  candidateIndex: number;
  channels: NotificationChannel[];
  sentAt: Date;
  response?: SubstitutionResponse;
  respondedAt?: Date;
  responseNote?: string;
  status: NotificationStatus;
  failureReason?: string;
}

// ==========================================
// 证书
// ==========================================

export type CertificateType = 'STANDARD' | 'EXCELLENT' | 'SPECIAL' | 'LONG_TERM';
export type CertificateStatus = 'DRAFT' | 'GENERATING' | 'READY' | 'REVOKED';

export interface Certificate {
  id: ID;
  certificateNumber: string;
  volunteerId: ID;
  eventId: ID;
  type: CertificateType;
  title: string;
  volunteerName: string;
  idCardMasked: string;
  organization: string;
  eventName: string;
  eventDate: DateRange;
  totalHours: number;
  positions: string[];
  venues: string[];
  averageRating: number;
  performanceTags: string[];
  issuedBy: string;
  issuedAt: Date;
  validUntil?: Date;
  qrCodeUrl: string;
  verifyCode: string;
  pdfUrl: string;
  fileSize: number;
  downloadCount: number;
  templateId?: ID;
  status: CertificateStatus;
  revokedReason?: string;
  revokedAt?: Date;
  revokedBy?: ID;
  batchJobId?: ID;
}

// ==========================================
// 评价
// ==========================================

export type EvaluatorType = 'SUPERVISOR' | 'PEER' | 'VISITOR' | 'SYSTEM';
export type EvaluationStatus = 'DRAFT' | 'PUBLISHED' | 'RETRACTED';
export type EvaluationTagCategory = 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
export type VolunteerLevel = 'BRONZE' | 'SILVER' | 'GOLD' | 'PLATINUM';

export interface EvaluationTag {
  id: ID;
  name: string;
  category: EvaluationTagCategory;
  usageCount: number;
}

export interface Evaluation {
  id: ID;
  volunteerId: ID;
  eventId: ID;
  evaluatorId: ID;
  evaluatorType: EvaluatorType;
  evaluatorName: string;
  scores: {
    attitude: number;
    professionalism: number;
    attendance: number;
    teamwork: number;
    discipline: number;
  };
  overallScore: number;
  tags: ID[];
  comment: string;
  shiftAssignmentId?: ID;
  status: EvaluationStatus;
  isAnonymous: boolean;
}

export interface VolunteerStatsFull {
  volunteerId: ID;
  eventId?: ID;
  totalShifts: number;
  completedShifts: number;
  totalHours: number;
  attendanceRate: number;
  evaluationCount: number;
  avgOverallScore: number;
  avgScores: {
    attitude: number;
    professionalism: number;
    attendance: number;
    teamwork: number;
    discipline: number;
  };
  topPositiveTags: { name: string; count: number }[];
  topNegativeTags: { name: string; count: number }[];
  creditScore: number;
  level: VolunteerLevel;
  updatedAt: Date;
}

// ==========================================
// 黑名单
// ==========================================

export type BlacklistViolationType = 'NO_SHOW' | 'TARDINESS' | 'REFUSE_SUBSTITUTE' | 'BAD_ATTITUDE' | 'VIOLATE_RULES' | 'FRAUD' | 'NEGLIGENCE' | 'OTHER';
export type BlacklistAction = 'CREDIT_DEDUCTION' | 'SUSPENSION' | 'BLACKLIST_TEMP' | 'BLACKLIST_PERM';
export type BlacklistStatus = 'ACTIVE' | 'EXPIRED' | 'REVOKED';
export type AppealStatus = 'NONE' | 'PENDING' | 'REJECTED' | 'ACCEPTED';

export interface BlacklistRecord {
  id: ID;
  volunteerId: ID;
  volunteerName: string;
  violationType: BlacklistViolationType;
  violationDescription: string;
  evidenceUrls: string[];
  action: BlacklistAction;
  actionDescription: string;
  creditScoreDeduction: number;
  effectiveFrom: Date;
  effectiveTo?: Date;
  isPermanent: boolean;
  handledBy: ID;
  handledByName: string;
  handledAt: Date;
  appealStatus: AppealStatus;
  appealNote?: string;
  appealHandledBy?: ID;
  appealHandledAt?: Date;
  status: BlacklistStatus;
}

export interface BlacklistRestriction {
  type: 'CANNOT_APPLY' | 'CANNOT_BE_ASSIGNED' | 'CANNOT_EARN_CERT' | 'REQUIRE_APPROVAL';
  description: string;
}

export interface BlacklistCheckResult {
  isBlacklisted: boolean;
  activeRecord?: BlacklistRecord;
  restrictions: BlacklistRestriction[];
}

// ==========================================
// NFC 终端
// ==========================================

export interface NFCTerminal {
  id: ID;
  name: string;
  code: string;
  venueId: ID;
  positionId?: ID;
  location: string;
  gps: GPS;
  deviceKey: string;
  deviceModel?: string;
  osVersion?: string;
  appVersion?: string;
  isActive: boolean;
  lastHeartbeat?: Date;
  networkStatus: 'ONLINE' | 'OFFLINE';
  offlineCacheSize: number;
}

export interface NFCTagData {
  volunteerId: ID;
  name: string;
  cardNumber: string;
  token: string;
  signature: string;
  validFrom: Date;
  validTo: Date;
  version: number;
}

// ==========================================
// 会展活动
// ==========================================

export type EventStatus = 'DRAFT' | 'REGISTRATION' | 'TRAINING' | 'ONGOING' | 'COMPLETED' | 'ARCHIVED';

export interface Event {
  id: ID;
  name: string;
  code: string;
  description: string;
  startDate: Date;
  endDate: Date;
  location: string;
  logoUrl?: string;
  organizer?: string;
  expectedVolunteers?: number;
  status: EventStatus;
  createdBy: ID;
}

// ==========================================
// 审核
// ==========================================

export type AuditStage = 'FIRST' | 'SECOND' | 'FINAL';
export type AuditResult = 'PASSED' | 'REJECTED' | 'NEED_MORE_INFO';

export interface AuditRecord {
  id: ID;
  volunteerId: ID;
  auditStage: AuditStage;
  auditorId: ID;
  auditorName: string;
  result: AuditResult;
  comment: string;
  createdAt: Date;
}

// ==========================================
// 通知
// ==========================================

export interface Notification {
  id: ID;
  userId: ID;
  userType: 'VOLUNTEER' | 'ADMIN';
  type: string;
  title: string;
  content: string;
  data?: any;
  isRead: boolean;
  readAt?: Date;
  createdAt: Date;
}

// ==========================================
// 信用分历史
// ==========================================

export interface CreditScoreHistory {
  id: ID;
  volunteerId: ID;
  oldScore: number;
  newScore: number;
  changeAmount: number;
  reason: string;
  operatorId?: ID;
  createdAt: Date;
}
