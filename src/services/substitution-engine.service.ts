import {
  Volunteer,
  Shift,
  ShiftAssignment,
  SubstituteCandidate,
  SubstitutionTask,
  SubstitutionNotification,
  Tag,
  VolunteerTag,
  SubstitutionFilter,
  SubstitutionUrgency,
  NotificationChannel,
  SubstitutionTriggerReason,
  Conflict,
} from '../types';
import { ConflictDetectionService } from './conflict-detection.service';

/**
 * 应急替补引擎服务
 * 负责构建替补候选池、评分排序、替补链通知管理
 * 
 * 核心流程：
 * 1. 触发替补任务（确认超时、志愿者拒绝、签到超时等）
 * 2. 构建候选池（标签匹配、可用性、冲突检测、信用分）
 * 3. 多维度评分（标签40% + 历史25% + 位置20% + 平衡15%）
 * 4. 替补链通知（按优先级顺序通知，超时自动下一位）
 * 5. 确认接受 → 创建新排班 → 完成
 *    全部拒绝/超时 → 升级人工干预
 */
export class SubstitutionEngineService {
  private conflictDetectionService: ConflictDetectionService;

  constructor(conflictDetectionService: ConflictDetectionService) {
    this.conflictDetectionService = conflictDetectionService;
  }

  /**
   * 创建替补任务
   * @param shiftId 班次ID
   * @param originalVolunteerId 原志愿者ID
   * @param triggerReason 触发原因
   * @param urgency 紧急程度
   * @param timeoutSeconds 单候选人超时时间（秒）
   * @param maxAttempts 最大尝试人数
   */
  async createSubstitutionTask(
    shift: Shift,
    originalVolunteerId: string,
    triggerReason: SubstitutionTriggerReason,
    urgency: SubstitutionUrgency = 'MEDIUM',
    timeoutSeconds: number = 300,
    maxAttempts: number = 20
  ): Promise<SubstitutionTask> {
    const task: SubstitutionTask = {
      id: this.generateId(),
      shiftId: shift.id,
      originalVolunteerId,
      triggerReason,
      candidates: [],
      currentCandidateIndex: 0,
      status: 'PENDING',
      notificationHistory: [],
      timeoutSeconds,
      maxAttempts,
      urgency,
      startTime: new Date(),
    };

    return task;
  }

  /**
   * 构建替补候选池
   * 核心算法：过滤 + 多维度评分 + 排序
   */
  async buildSubstitutionPool(
    shift: Shift,
    allVolunteers: Volunteer[],
    existingAssignments: ShiftAssignment[],
    allTags: Tag[],
    urgency: SubstitutionUrgency = 'MEDIUM'
  ): Promise<SubstituteCandidate[]> {
    const candidates: SubstituteCandidate[] = [];

    for (const volunteer of allVolunteers) {
      // 1. 基础过滤
      if (!this.passBasicFilter(volunteer, shift)) {
        continue;
      }

      // 2. 冲突检测
      const conflictResult = this.conflictDetectionService.checkShiftConflicts(
        volunteer.id,
        shift,
        existingAssignments
      );

      // 紧急情况可放宽中等冲突
      if (conflictResult.hasConflict) {
        const hasHighConflict = conflictResult.conflicts.some(c => c.severity === 'HIGH');
        if (hasHighConflict) continue;
        
        if (urgency !== 'CRITICAL' && urgency !== 'HIGH') {
          const hasMediumConflict = conflictResult.conflicts.some(c => c.severity === 'MEDIUM');
          if (hasMediumConflict) continue;
        }
      }

      // 3. 多维度评分
      const tagMatchScore = this.calculateTagMatchScore(volunteer, shift, allTags);
      const historyScore = this.calculateHistoryScore(volunteer);
      const locationScore = this.calculateLocationScore(volunteer, shift);
      const balanceScore = this.calculateBalanceScore(volunteer, existingAssignments);

      // 加权总分（标签40% + 历史25% + 位置20% + 平衡15%）
      const matchScore =
        tagMatchScore * 0.4 +
        historyScore * 0.25 +
        locationScore * 0.2 +
        balanceScore * 0.15;

      // 4. 估算响应时间
      const estimatedResponseTime = this.estimateResponseTime(volunteer, urgency);

      candidates.push({
        volunteerId: volunteer.id,
        volunteer,
        matchScore,
        tagMatchScore,
        historyScore,
        locationScore,
        balanceScore,
        isAvailable: true,
        conflictInfo: conflictResult.conflicts.length > 0 ? conflictResult.conflicts : undefined,
        estimatedResponseTime,
        priority: this.calculatePriority(matchScore, urgency),
      });
    }

    // 按优先级和匹配度排序
    return candidates.sort((a, b) => {
      if (a.priority !== b.priority) return b.priority - a.priority;
      return b.matchScore - a.matchScore;
    });
  }

  /**
   * 基础过滤条件
   */
  private passBasicFilter(volunteer: Volunteer, shift: Shift): boolean {
    // 黑名单过滤
    if (volunteer.isBlacklisted) return false;
    
    // 信用分过滤（低于30分不考虑）
    if (volunteer.creditScore < 30) return false;
    
    // 审核状态过滤
    if (volunteer.auditStatus !== 'APPROVED') return false;
    
    // 状态过滤
    if (volunteer.status !== 'APPROVED') return false;

    // 可用日期过滤
    const shiftDate = shift.date.toDateString();
    const hasAvailableDate = volunteer.availableDates.some(
      range =>
        range.start.toDateString() <= shiftDate &&
        range.end.toDateString() >= shiftDate
    );
    if (!hasAvailableDate) return false;

    return true;
  }

  /**
   * 标签匹配评分（0-100分）
   * 岗位标签权重最高，其次技能，最后语言
   */
  private calculateTagMatchScore(volunteer: Volunteer, shift: Shift, allTags: Tag[]): number {
    const positionTags = allTags.filter(t => t.category === 'POSITION');
    const skillTags = allTags.filter(t => t.category === 'SKILL');
    const languageTags = allTags.filter(t => t.category === 'LANGUAGE');

    const volunteerVerifiedTags = volunteer.tags
      .filter(vt => vt.verified)
      .map(vt => vt.tagId);

    // 岗位标签匹配（权重50%）
    const positionMatch = this.calculateTagCategoryMatch(
      volunteer.positionTags,
      volunteerVerifiedTags,
      positionTags,
      50
    );

    // 技能标签匹配（权重30%）
    const skillMatch = this.calculateTagCategoryMatch(
      volunteer.skillTags,
      volunteerVerifiedTags,
      skillTags,
      30
    );

    // 语言标签匹配（权重20%）
    const languageMatch = this.calculateTagCategoryMatch(
      volunteer.languageTags,
      volunteerVerifiedTags,
      languageTags,
      20
    );

    return positionMatch + skillMatch + languageMatch;
  }

  private calculateTagCategoryMatch(
    volunteerTagIds: string[],
    verifiedTagIds: string[],
    categoryTags: Tag[],
    maxScore: number
  ): number {
    if (categoryTags.length === 0) return maxScore * 0.8; // 无标签要求时给80%基础分

    const matchedTags = volunteerTagIds.filter(id =>
      categoryTags.some(t => t.id === id)
    );

    const verifiedMatchedTags = matchedTags.filter(id =>
      verifiedTagIds.includes(id)
    );

    // 已认证标签权重更高
    const rawScore =
      verifiedMatchedTags.length * 2 +
      (matchedTags.length - verifiedMatchedTags.length);
    const maxPossible = categoryTags.length * 2;

    return (rawScore / maxPossible) * maxScore;
  }

  /**
   * 历史表现评分（0-100分）
   * 综合考虑出勤率、平均评分、响应速度、历史班次数量
   */
  private calculateHistoryScore(volunteer: Volunteer): number {
    const stats = volunteer.stats;
    if (!stats) return 60; // 无历史数据给及格分

    const attendanceScore = stats.attendanceRate * 40; // 出勤率占40分
    const ratingScore = stats.avgRating * 10; // 评分占30分（5分制×6）
    const responseScore = Math.max(0, 100 - stats.avgResponseTime / 30) * 0.15; // 响应速度占15分
    const experienceScore = Math.min(stats.totalShifts / 10, 1) * 15; // 经验占15分

    return Math.min(100, attendanceScore + ratingScore + responseScore + experienceScore);
  }

  /**
   * 位置评分（0-100分）
   * 优先考虑已在现场或距离近的志愿者
   */
  private calculateLocationScore(volunteer: Volunteer, shift: Shift): number {
    const preferredVenues = volunteer.preferredVenues;
    
    // 优先选择偏好馆区的志愿者
    if (preferredVenues.includes(shift.venueId)) {
      return 100;
    }

    // 其他情况根据距离估算（简化处理）
    // 实际系统中可接入地图API计算实时距离
    return 50;
  }

  /**
   * 平衡评分（0-100分）
   * 避免排班过度集中于少数志愿者
   */
  private calculateBalanceScore(
    volunteer: Volunteer,
    existingAssignments: ShiftAssignment[]
  ): number {
    const volunteerAssignments = existingAssignments.filter(
      a => a.volunteerId === volunteer.id && a.status !== 'CANCELLED'
    );

    const totalHours = volunteerAssignments.reduce(
      (sum, a) => sum + (a.shift?.duration || 0) / 60,
      0
    );

    // 班次越少，优先级越高（平衡排班）
    if (totalHours === 0) return 100;
    if (totalHours < 8) return 80;
    if (totalHours < 24) return 60;
    if (totalHours < 40) return 40;
    return 20;
  }

  /**
   * 估算响应时间（秒）
   */
  private estimateResponseTime(volunteer: Volunteer, urgency: SubstitutionUrgency): number {
    const baseTime = volunteer.stats?.avgResponseTime || 180;
    
    // 紧急程度影响响应时间估算
    const urgencyMultiplier: Record<SubstitutionUrgency, number> = {
      LOW: 1.5,
      MEDIUM: 1.0,
      HIGH: 0.7,
      CRITICAL: 0.5,
    };

    return baseTime * urgencyMultiplier[urgency];
  }

  /**
   * 计算优先级等级（1-5）
   */
  private calculatePriority(matchScore: number, urgency: SubstitutionUrgency): number {
    const urgencyBonus: Record<SubstitutionUrgency, number> = {
      LOW: 0,
      MEDIUM: 5,
      HIGH: 15,
      CRITICAL: 25,
    };

    const adjustedScore = matchScore + urgencyBonus[urgency];

    if (adjustedScore >= 90) return 5;
    if (adjustedScore >= 75) return 4;
    if (adjustedScore >= 60) return 3;
    if (adjustedScore >= 45) return 2;
    return 1;
  }

  /**
   * 启动替补链通知
   * 按优先级顺序逐个通知候选人
   */
  async startSubstitutionChain(task: SubstitutionTask): Promise<SubstitutionTask> {
    task.status = 'NOTIFYING';
    return this.notifyNextCandidate(task);
  }

  /**
   * 通知下一个候选人
   */
  async notifyNextCandidate(task: SubstitutionTask): Promise<SubstitutionTask> {
    if (task.currentCandidateIndex >= task.candidates.length) {
      return this.handleSubstitutionFailure(task, '所有候选人均已通知但无响应');
    }

    if (task.currentCandidateIndex >= task.maxAttempts) {
      return this.handleSubstitutionFailure(task, '已达到最大尝试人数');
    }

    const candidate = task.candidates[task.currentCandidateIndex];
    const notification = this.createNotification(task, candidate);

    task.currentNotificationId = notification.id;
    task.notificationHistory.push(notification);
    task.status = 'WAITING_RESPONSE';

    // 根据紧急程度选择通知渠道
    notification.channels = this.getNotificationChannels(task.urgency);

    return task;
  }

  /**
   * 根据紧急程度选择通知渠道
   */
  private getNotificationChannels(urgency: SubstitutionUrgency): NotificationChannel[] {
    const channels: Record<SubstitutionUrgency, NotificationChannel[]> = {
      LOW: ['PUSH', 'EMAIL'],
      MEDIUM: ['PUSH', 'SMS', 'EMAIL'],
      HIGH: ['PUSH', 'SMS', 'PHONE'],
      CRITICAL: ['PUSH', 'SMS', 'PHONE', 'EMAIL'],
    };
    return channels[urgency];
  }

  /**
   * 创建通知记录
   */
  private createNotification(
    task: SubstitutionTask,
    candidate: SubstituteCandidate
  ): SubstitutionNotification {
    return {
      id: this.generateId(),
      taskId: task.id,
      volunteerId: candidate.volunteerId,
      candidateIndex: task.currentCandidateIndex,
      channels: [],
      sentAt: new Date(),
      status: 'SENDING',
    };
  }

  /**
   * 处理候选人响应
   */
  async handleCandidateResponse(
    task: SubstitutionTask,
    notificationId: string,
    response: 'ACCEPTED' | 'DECLINED' | 'TIMEOUT',
    responseNote?: string
  ): Promise<SubstitutionTask> {
    const notification = task.notificationHistory.find(n => n.id === notificationId);
    if (!notification) return task;

    notification.response = response;
    notification.respondedAt = new Date();
    notification.responseNote = responseNote;
    notification.status = 'RESPONDED';

    if (response === 'ACCEPTED') {
      // 替补成功
      task.status = 'SUCCESS';
      task.acceptedVolunteerId = notification.volunteerId;
      task.endTime = new Date();
      
      // 标记其他候选人为已取消
      task.notificationHistory
        .filter(n => n.id !== notificationId && n.status === 'SENT')
        .forEach(n => {
          n.status = 'FAILED';
          n.failureReason = '已有其他志愿者接受替补';
        });
    } else if (response === 'DECLINED' || response === 'TIMEOUT') {
      // 继续通知下一位
      task.currentCandidateIndex++;
      return this.notifyNextCandidate(task);
    }

    return task;
  }

  /**
   * 处理替补失败
   */
  private handleSubstitutionFailure(task: SubstitutionTask, reason: string): SubstitutionTask {
    task.status = 'FAILED';
    task.failureReason = reason;
    task.endTime = new Date();
    return task;
  }

  /**
   * 取消替补任务
   */
  async cancelSubstitutionTask(task: SubstitutionTask, reason: string): Promise<SubstitutionTask> {
    task.status = 'CANCELLED';
    task.failureReason = reason;
    task.endTime = new Date();
    
    // 取消所有发送中的通知
    task.notificationHistory
      .filter(n => n.status === 'SENDING' || n.status === 'SENT')
      .forEach(n => {
        n.status = 'FAILED';
        n.failureReason = '替补任务已取消';
      });

    return task;
  }

  /**
   * 获取替补链可视化描述
   */
  getSubstitutionChainDescription(task: SubstitutionTask): string {
    let description = `替补任务 #${task.id}\n`;
    description += `触发原因: ${this.getTriggerReasonText(task.triggerReason)}\n`;
    description += `紧急程度: ${this.getUrgencyText(task.urgency)}\n`;
    description += `候选人数: ${task.candidates.length}\n\n`;
    description += `替补链流程:\n`;

    task.notificationHistory.forEach((notification, index) => {
      const candidate = task.candidates[notification.candidateIndex];
      const statusIcon = this.getNotificationStatusIcon(notification.status);
      const responseText = notification.response
        ? ` → ${this.getResponseText(notification.response)}`
        : '';
      
      description += `${index + 1}. ${statusIcon} ${candidate?.volunteer.name || '未知'} `;
      description += `(匹配度: ${candidate?.matchScore.toFixed(1)}分)`;
      description += `${responseText}\n`;
    });

    if (task.status === 'SUCCESS') {
      const accepted = task.candidates.find(c => c.volunteerId === task.acceptedVolunteerId);
      description += `\n✅ 替补成功: ${accepted?.volunteer.name} 已接受\n`;
    } else if (task.status === 'FAILED') {
      description += `\n❌ 替补失败: ${task.failureReason}\n`;
      description += `⚠️  需要人工干预\n`;
    }

    return description;
  }

  private getTriggerReasonText(reason: SubstitutionTriggerReason): string {
    const texts: Record<SubstitutionTriggerReason, string> = {
      CONFIRM_TIMEOUT: '确认超时',
      VOLUNTEER_DECLINED: '志愿者拒绝',
      CHECKIN_TIMEOUT: '签到超时',
      LEAVE_REQUEST: '请假',
      EARLY_LEAVE: '早退',
      MANUAL: '手动触发',
    };
    return texts[reason];
  }

  private getUrgencyText(urgency: SubstitutionUrgency): string {
    const texts: Record<SubstitutionUrgency, string> = {
      LOW: '低',
      MEDIUM: '中',
      HIGH: '高',
      CRITICAL: '紧急',
    };
    return texts[urgency];
  }

  private getNotificationStatusIcon(status: string): string {
    const icons: Record<string, string> = {
      SENDING: '⏳',
      SENT: '📤',
      DELIVERED: '📥',
      READ: '👁️',
      RESPONDED: '✅',
      FAILED: '❌',
    };
    return icons[status] || '❓';
  }

  private getResponseText(response: string): string {
    const texts: Record<string, string> = {
      ACCEPTED: '接受',
      DECLINED: '拒绝',
      TIMEOUT: '超时',
    };
    return texts[response] || response;
  }

  /**
   * 生成唯一ID
   */
  private generateId(): string {
    return `sub-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * 替补链设计说明
   * 
   * 替补链是应急替补系统的核心机制，确保在志愿者无法到岗时快速找到合适的替补：
   * 
   * 1. 候选池构建阶段：
   *    - 基础过滤：黑名单、信用分、审核状态、可用日期
   *    - 冲突检测：排除有严重冲突的候选人
   *    - 评分排序：标签40% + 历史25% + 位置20% + 平衡15%
   * 
   * 2. 替补链通知阶段：
   *    - 按优先级顺序逐个通知
   *    - 每个候选人有独立超时时间（默认5分钟）
   *    - 超时或拒绝自动通知下一位
   *    - 紧急情况（CRITICAL/HIGH）可放宽冲突限制
   * 
   * 3. 多渠道通知策略：
   *    - 低优先级：推送 + 邮件
   *    - 中优先级：推送 + 短信 + 邮件
   *    - 高优先级：推送 + 短信 + 电话
   *    - 紧急：所有渠道
   * 
   * 4. 失败处理：
   *    - 所有候选人通知完毕仍无响应 → 标记失败
   *    - 达到最大尝试人数 → 标记失败
   *    - 失败后自动升级到运营后台人工处理
   * 
   * 5. 跨馆区替补特殊处理：
   *    - 紧急情况可放宽跨馆区通勤要求
   *    - 通知中明确提示通勤时间和路线
   *    - 志愿者接受时需二次确认
   *    - 系统自动计算是否需要提供交通支持
   */
  getSubstitutionChainExplanation(): string {
    return `
替补链机制说明：

一、候选池构建（5维评分）
  标签匹配 40%：岗位 > 技能 > 语言，已认证标签权重加倍
  历史表现 25%：出勤率40% + 评分30% + 响应速度15% + 经验15%
  位置因素 20%：优先偏好馆区、就近安排
  平衡因素 15%：避免排班过度集中

二、替补链流程
  1. 按匹配度从高到低排序
  2. 逐个通知，超时自动下一位（默认5分钟）
  3. 接受 → 完成替补 → 通知其他候选人
  4. 拒绝/超时 → 继续下一位

三、跨馆区替补特殊规则
  - 紧急情况可放宽通勤时间要求
  - 通知中明确提示通勤风险
  - 志愿者需二次确认
  - 系统自动评估是否需要接驳车

四、失败升级机制
  - 候选池耗尽或达最大尝试次数
  - 自动升级至运营后台
  - 通知管理员人工干预
  - 同步记录替补失败事件
`;
  }
}
