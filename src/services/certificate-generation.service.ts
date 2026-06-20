import * as PDFDocument from 'pdfkit';
import * as QRCode from 'qrcode';
import * as crypto from 'crypto';
import {
  Certificate,
  CertificateType,
  CertificateStatus,
  Volunteer,
  Event,
  WorkHourRecord,
  Evaluation,
  VolunteerStatsFull,
  DateRange,
} from '../types';

/**
 * 证书 PDF 生成服务
 * 负责生成志愿者服务证书，包含防伪特性
 * 
 * 核心功能：
 * 1. 证书生成条件校验
 * 2. PDF 文档生成（PDFKit）
 * 3. 防伪特性：水印、二维码、验证码
 * 4. 证书类型分级（标准/优秀/特殊/长期）
 * 5. 证书验证
 */
export class CertificateGenerationService {
  private static readonly MIN_HOURS_FOR_CERTIFICATE = 8;
  private static readonly MIN_ATTENDANCE_RATE = 0.8;
  private static readonly EXCELLENT_THRESHOLD_HOURS = 50;
  private static readonly EXCELLENT_THRESHOLD_RATING = 4.5;
  private static readonly LONG_TERM_THRESHOLD_HOURS = 100;

  /**
   * 检查是否满足证书生成条件
   */
  checkCertificateEligibility(
    volunteer: Volunteer,
    workHourRecords: WorkHourRecord[],
    eventId: string
  ): {
    eligible: boolean;
    certificateType?: CertificateType;
    reason?: string;
  } {
    const eventWorkHours = workHourRecords.filter(
      r => r.volunteerId === volunteer.id && r.status === 'AUDITED'
    );

    const totalHours = eventWorkHours.reduce(
      (sum, r) => sum + r.actualHours + r.overtimeHours,
      0
    );

    const totalScheduledHours = eventWorkHours.reduce(
      (sum, r) => sum + r.scheduledHours,
      0
    );

    const attendanceRate = totalScheduledHours > 0
      ? eventWorkHours.filter(r => r.actualHours > 0).length / eventWorkHours.length
      : 0;

    // 黑名单检查
    if (volunteer.isBlacklisted) {
      return { eligible: false, reason: '志愿者在黑名单中' };
    }

    // 最低工时检查
    if (totalHours < CertificateGenerationService.MIN_HOURS_FOR_CERTIFICATE) {
      return {
        eligible: false,
        reason: `服务工时不足（需${CertificateGenerationService.MIN_HOURS_FOR_CERTIFICATE}小时，实际${totalHours.toFixed(1)}小时）`,
      };
    }

    // 出勤率检查
    if (attendanceRate < CertificateGenerationService.MIN_ATTENDANCE_RATE) {
      return {
        eligible: false,
        reason: `出勤率不足（需${(CertificateGenerationService.MIN_ATTENDANCE_RATE * 100).toFixed(0)}%，实际${(attendanceRate * 100).toFixed(0)}%）`,
      };
    }

    // 确定证书类型
    const certificateType = this.determineCertificateType(
      totalHours,
      volunteer.stats?.avgRating || 0
    );

    return {
      eligible: true,
      certificateType,
    };
  }

  /**
   * 确定证书类型
   */
  private determineCertificateType(
    totalHours: number,
    avgRating: number
  ): CertificateType {
    if (totalHours >= CertificateGenerationService.LONG_TERM_THRESHOLD_HOURS) {
      return 'LONG_TERM';
    }

    if (
      totalHours >= CertificateGenerationService.EXCELLENT_THRESHOLD_HOURS &&
      avgRating >= CertificateGenerationService.EXCELLENT_THRESHOLD_RATING
    ) {
      return 'EXCELLENT';
    }

    return 'STANDARD';
  }

  /**
   * 生成证书数据
   */
  async createCertificate(
    volunteer: Volunteer,
    event: Event,
    workHourRecords: WorkHourRecord[],
    evaluations: Evaluation[],
    stats: VolunteerStatsFull,
    issuedBy: string
  ): Promise<Certificate> {
    const eligibility = this.checkCertificateEligibility(volunteer, workHourRecords, event.id);
    if (!eligibility.eligible || !eligibility.certificateType) {
      throw new Error(eligibility.reason || '不满足证书生成条件');
    }

    const eventWorkHours = workHourRecords.filter(
      r => r.volunteerId === volunteer.id && r.status === 'AUDITED'
    );

    const totalHours = eventWorkHours.reduce(
      (sum, r) => sum + r.actualHours + r.overtimeHours,
      0
    );

    const positions = [...new Set(eventWorkHours.map(r => r.shiftId))];
    const venues = [...new Set(eventWorkHours.map(r => r.shiftId))];

    const certificateNumber = this.generateCertificateNumber();
    const verifyCode = this.generateVerifyCode();

    const performanceTags = this.extractPerformanceTags(evaluations, volunteer.id);

    const certificate: Certificate = {
      id: this.generateId(),
      certificateNumber,
      volunteerId: volunteer.id,
      eventId: event.id,
      type: eligibility.certificateType,
      title: this.getCertificateTitle(eligibility.certificateType),
      volunteerName: volunteer.name,
      idCardMasked: this.maskIdCard(volunteer.idCard),
      organization: volunteer.organization,
      eventName: event.name,
      eventDate: {
        start: event.startDate,
        end: event.endDate,
      },
      totalHours: Math.round(totalHours * 100) / 100,
      positions,
      venues,
      averageRating: stats.avgOverallScore,
      performanceTags,
      issuedBy,
      issuedAt: new Date(),
      qrCodeUrl: '',
      verifyCode,
      pdfUrl: '',
      fileSize: 0,
      downloadCount: 0,
      status: 'GENERATING',
    };

    return certificate;
  }

  /**
   * 提取表现标签
   */
  private extractPerformanceTags(
    evaluations: Evaluation[],
    volunteerId: string
  ): string[] {
    const volunteerEvaluations = evaluations.filter(
      e => e.volunteerId === volunteerId && e.status === 'PUBLISHED'
    );

    const tagCounts: Record<string, number> = {};
    volunteerEvaluations.forEach(e => {
      e.tags.forEach(tagId => {
        tagCounts[tagId] = (tagCounts[tagId] || 0) + 1;
      });
    });

    return Object.entries(tagCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name]) => name);
  }

  /**
   * 生成证书编号
   */
  private generateCertificateNumber(): string {
    const year = new Date().getFullYear();
    const random = crypto.randomBytes(4).toString('hex').toUpperCase();
    return `VC-${year}-${random}`;
  }

  /**
   * 生成验证码
   */
  private generateVerifyCode(): string {
    return crypto.randomBytes(6).toString('hex').toUpperCase();
  }

  /**
   * 生成唯一ID
   */
  private generateId(): string {
    return `cert-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * 获取证书标题
   */
  private getCertificateTitle(type: CertificateType): string {
    const titles: Record<CertificateType, string> = {
      STANDARD: '志愿服务证书',
      EXCELLENT: '优秀志愿者证书',
      SPECIAL: '特殊贡献证书',
      LONG_TERM: '长期志愿服务证书',
    };
    return titles[type];
  }

  /**
   * 身份证号脱敏
   */
  private maskIdCard(idCard: string): string {
    if (idCard.length !== 18) return idCard;
    return idCard.substring(0, 6) + '********' + idCard.substring(14);
  }

  /**
   * 生成证书 PDF
   * 返回 PDF 二进制数据
   */
  async generateCertificatePDF(
    certificate: Certificate,
    verifyBaseUrl: string
  ): Promise<Buffer> {
    return new Promise(async (resolve, reject) => {
      try {
        const doc = new PDFDocument({
          size: 'A4',
          layout: 'landscape',
          margin: 0,
          info: {
            Title: certificate.title,
            Author: certificate.issuedBy,
            Subject: `${certificate.volunteerName} - ${certificate.eventName}`,
            Keywords: '志愿服务证书,志愿者,会展',
            CreationDate: new Date(),
          },
        });

        const chunks: Buffer[] = [];
        doc.on('data', (chunk: Buffer) => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);

        // 绘制背景和边框
        this.drawCertificateBorder(doc);

        // 绘制水印
        this.drawWatermark(doc, certificate.eventName);

        // 绘制内容
        await this.drawCertificateContent(doc, certificate, verifyBaseUrl);

        doc.end();
      } catch (error) {
        reject(error);
      }
    });
  }

  /**
   * 绘制证书边框
   */
  private drawCertificateBorder(doc: PDFKit.PDFDocument): void {
    const pageWidth = doc.page.width;
    const pageHeight = doc.page.height;
    const margin = 30;

    // 外边框
    doc
      .rect(margin, margin, pageWidth - margin * 2, pageHeight - margin * 2)
      .lineWidth(3)
      .strokeColor('#8B4513')
      .stroke();

    // 内边框
    doc
      .rect(margin + 10, margin + 10, pageWidth - margin * 2 - 20, pageHeight - margin * 2 - 20)
      .lineWidth(1)
      .strokeColor('#DAA520')
      .stroke();

    // 四角装饰
    const cornerSize = 40;
    const corners = [
      { x: margin, y: margin },
      { x: pageWidth - margin - cornerSize, y: margin },
      { x: margin, y: pageHeight - margin - cornerSize },
      { x: pageWidth - margin - cornerSize, y: pageHeight - margin - cornerSize },
    ];

    corners.forEach(corner => {
      doc
        .moveTo(corner.x, corner.y)
        .lineTo(corner.x + cornerSize, corner.y)
        .lineTo(corner.x + cornerSize, corner.y + 10)
        .lineTo(corner.x + 10, corner.y + 10)
        .lineTo(corner.x + 10, corner.y + cornerSize)
        .lineTo(corner.x, corner.y + cornerSize)
        .closePath()
        .fillColor('#DAA520')
        .fill();
    });
  }

  /**
   * 绘制水印
   */
  private drawWatermark(doc: PDFKit.PDFDocument, text: string): void {
    const pageWidth = doc.page.width;
    const pageHeight = doc.page.height;

    doc.save();
    doc.opacity(0.08);
    doc.fontSize(80);
    doc.fillColor('#8B4513');
    doc.rotate(-30, { origin: [pageWidth / 2, pageHeight / 2] });

    for (let i = -2; i < 3; i++) {
      for (let j = -2; j < 3; j++) {
        doc.text(
          text,
          pageWidth / 2 - 300 + i * 400,
          pageHeight / 2 - 100 + j * 200,
          { width: 600, align: 'center' }
        );
      }
    }

    doc.restore();
  }

  /**
   * 绘制证书内容
   */
  private async drawCertificateContent(
    doc: PDFKit.PDFDocument,
    certificate: Certificate,
    verifyBaseUrl: string
  ): Promise<void> {
    const pageWidth = doc.page.width;
    const pageHeight = doc.page.height;
    const centerX = pageWidth / 2;

    // 标题
    doc
      .fontSize(48)
      .fillColor('#8B4513')
      .text(certificate.title, 50, 80, {
        width: pageWidth - 100,
        align: 'center',
      });

    // 证书编号
    doc
      .fontSize(12)
      .fillColor('#666')
      .text(`证书编号：${certificate.certificateNumber}`, 50, 140, {
        align: 'left',
      });

    doc
      .fontSize(12)
      .fillColor('#666')
      .text(`验证码：${certificate.verifyCode}`, pageWidth - 250, 140, {
        align: 'right',
      });

    // 正文内容
    const contentY = 180;

    doc
      .fontSize(16)
      .fillColor('#333')
      .text('兹证明', centerX - 400, contentY, {
        width: 800,
        align: 'center',
      });

    // 志愿者姓名（放大显示）
    doc
      .fontSize(32)
      .fillColor('#8B4513')
      .text(certificate.volunteerName, centerX - 400, contentY + 40, {
        width: 800,
        align: 'center',
      });

    // 身份证号和组织
    doc
      .fontSize(14)
      .fillColor('#666')
      .text(
        `（身份证号：${certificate.idCardMasked}）`,
        centerX - 400,
        contentY + 90,
        { width: 800, align: 'center' }
      );

    doc
      .fontSize(14)
      .fillColor('#666')
      .text(
        `所在单位/学校：${certificate.organization}`,
        centerX - 400,
        contentY + 115,
        { width: 800, align: 'center' }
      );

    // 服务内容
    const serviceY = contentY + 160;
    doc
      .fontSize(14)
      .fillColor('#333')
      .text(
        `于 ${this.formatDate(certificate.eventDate.start)} 至 ${this.formatDate(certificate.eventDate.end)}`,
        centerX - 400,
        serviceY,
        { width: 800, align: 'center' }
      );

    doc
      .fontSize(14)
      .fillColor('#333')
      .text(
        `参加「${certificate.eventName}」志愿服务，`,
        centerX - 400,
        serviceY + 30,
        { width: 800, align: 'center' }
      );

    // 服务数据
    const dataY = serviceY + 80;
    doc
      .fontSize(14)
      .fillColor('#333')
      .text(
        `累计服务 ${certificate.totalHours.toFixed(1)} 小时，`,
        centerX - 400,
        dataY,
        { width: 800, align: 'center' }
      );

    if (certificate.averageRating > 0) {
      doc
        .fontSize(14)
        .fillColor('#333')
        .text(
          `综合评价 ${certificate.averageRating.toFixed(1)} 分（满分5分），`,
          centerX - 400,
          dataY + 30,
          { width: 800, align: 'center' }
        );
    }

    // 表现标签
    if (certificate.performanceTags.length > 0) {
      doc
        .fontSize(14)
        .fillColor('#333')
        .text(
          `表现标签：${certificate.performanceTags.join('、')}，`,
          centerX - 400,
          dataY + 60,
          { width: 800, align: 'center' }
        );
    }

    // 结束语
    const endY = dataY + 110;
    doc
      .fontSize(14)
      .fillColor('#333')
      .text(
        '服务期间表现优秀，特发此证，以资鼓励。',
        centerX - 400,
        endY,
        { width: 800, align: 'center' }
      );

    // 签发信息
    const issueY = pageHeight - 100;
    doc
      .fontSize(14)
      .fillColor('#333')
      .text(`签发单位：${certificate.issuedBy}`, 80, issueY, {
        align: 'left',
      });

    doc
      .fontSize(14)
      .fillColor('#333')
      .text(`签发日期：${this.formatDate(certificate.issuedAt)}`, 80, issueY + 25, {
        align: 'left',
      });

    // 生成二维码
    const verifyUrl = `${verifyBaseUrl}/verify?code=${certificate.verifyCode}&no=${certificate.certificateNumber}`;
    const qrCodeBuffer = await QRCode.toBuffer(verifyUrl, {
      width: 100,
      margin: 1,
      color: {
        dark: '#000000',
        light: '#ffffff',
      },
    });

    // 绘制二维码
    doc.image(qrCodeBuffer, pageWidth - 180, issueY - 10, {
      width: 100,
      height: 100,
    });

    doc
      .fontSize(10)
      .fillColor('#666')
      .text('扫描验证证书', pageWidth - 180, issueY + 95, {
        width: 100,
        align: 'center',
      });

    // 防伪纹
    this.drawSecurityPattern(doc);
  }

  /**
   * 绘制防伪纹
   */
  private drawSecurityPattern(doc: PDFKit.PDFDocument): void {
    const pageWidth = doc.page.width;
    const pageHeight = doc.page.height;

    doc.save();
    doc.opacity(0.3);
    doc.strokeColor('#DAA520');
    doc.lineWidth(0.5);

    // 绘制细密的波浪线作为防伪纹
    for (let y = 40; y < pageHeight - 40; y += 3) {
      doc.moveTo(40, y);
      for (let x = 40; x < pageWidth - 40; x += 10) {
        const wave = Math.sin((x + y) * 0.1) * 1.5;
        doc.lineTo(x, y + wave);
      }
      doc.stroke();
    }

    doc.restore();
  }

  /**
   * 格式化日期
   */
  private formatDate(date: Date): string {
    return new Date(date).toLocaleDateString('zh-CN', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  }

  /**
   * 验证证书
   */
  verifyCertificate(
    certificate: Certificate,
    verifyCode: string,
    certificateNumber: string
  ): { valid: boolean; message: string; certificate?: Certificate } {
    if (certificate.status === 'REVOKED') {
      return { valid: false, message: '证书已被吊销' };
    }

    if (certificate.certificateNumber !== certificateNumber) {
      return { valid: false, message: '证书编号不匹配' };
    }

    if (certificate.verifyCode !== verifyCode) {
      return { valid: false, message: '验证码不匹配' };
    }

    return {
      valid: true,
      message: '证书验证通过',
      certificate,
    };
  }

  /**
   * 吊销证书
   */
  revokeCertificate(
    certificate: Certificate,
    reason: string,
    revokedBy: string
  ): Certificate {
    certificate.status = 'REVOKED';
    certificate.revokedReason = reason;
    certificate.revokedAt = new Date();
    certificate.revokedBy = revokedBy;
    return certificate;
  }

  /**
   * 批量生成证书
   */
  async batchGenerateCertificates(
    volunteers: Volunteer[],
    event: Event,
    workHourRecords: WorkHourRecord[],
    evaluations: Evaluation[],
    statsMap: Map<string, VolunteerStatsFull>,
    issuedBy: string,
    verifyBaseUrl: string
  ): Promise<{
    certificates: Certificate[];
    pdfBuffers: Map<string, Buffer>;
    failed: { volunteerId: string; reason: string }[];
  }> {
    const certificates: Certificate[] = [];
    const pdfBuffers = new Map<string, Buffer>();
    const failed: { volunteerId: string; reason: string }[] = [];

    for (const volunteer of volunteers) {
      try {
        const stats = statsMap.get(volunteer.id);
        if (!stats) {
          failed.push({ volunteerId: volunteer.id, reason: '缺少统计数据' });
          continue;
        }

        const certificate = await this.createCertificate(
          volunteer,
          event,
          workHourRecords,
          evaluations,
          stats,
          issuedBy
        );

        const pdfBuffer = await this.generateCertificatePDF(certificate, verifyBaseUrl);
        certificate.fileSize = pdfBuffer.length;
        certificate.status = 'READY';

        certificates.push(certificate);
        pdfBuffers.set(certificate.id, pdfBuffer);
      } catch (error) {
        failed.push({
          volunteerId: volunteer.id,
          reason: error instanceof Error ? error.message : '未知错误',
        });
      }
    }

    return { certificates, pdfBuffers, failed };
  }

  /**
   * 证书生成说明
   */
  getCertificateGenerationExplanation(): string {
    return `
证书生成规则说明：

一、获取条件
  - 最低服务工时：≥8小时
  - 最低出勤率：≥80%
  - 不在黑名单中
  - 工时记录已审核通过

二、证书类型
  1. 标准证书：满足基本条件
  2. 优秀证书：≥50小时 且 平均评分≥4.5分
  3. 长期证书：≥100小时
  4. 特殊证书：管理员手动颁发

三、防伪特性
  - 水印：会展名称斜向重复水印
  - 二维码：包含验证链接，扫描可在线验证
  - 验证码：6位随机验证码
  - 证书编号：VC-年份-8位随机码
  - 防伪纹：细密波浪线底纹
  - 四角装饰：金色花纹边框

四、PDF 技术栈
  - 生成：PDFKit
  - 二维码：qrcode
  - 加密：可添加密码保护（可选）
  - 验证：在线API接口验证

五、验证方式
  1. 扫描二维码访问验证页面
  2. 输入证书编号和验证码
  3. 系统返回验证结果和证书详情
  4. 已吊销证书会显示吊销原因
`;
  }
}
