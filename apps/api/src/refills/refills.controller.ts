import { Body, Controller, Delete, Get, HttpCode, Param, ParseEnumPipe, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { NotificationPurpose } from '@prisma/client';
import { Actor, CurrentActor, Role, Roles, Webhook } from '../common/auth';
import { PatientData } from '../common/patient-access';
import { PatientsService } from '../patients/patients.service';
import { NotificationsService } from './notifications.service';
import { ContactPreferenceDto, DeliveryReportDto, FacilityProfileDto, RefillListQuery, RequestRefillDto, SmsTemplateDto } from './refills.dto';
import { RefillsService } from './refills.service';

const PHARMACY = [Role.PHARMACIST, Role.PHARMACY_TECHNICIAN];

@ApiTags('refills')
@Controller()
export class RefillsController {
  constructor(
    private readonly refills: RefillsService,
    private readonly notifications: NotificationsService,
    private readonly patients: PatientsService,
  ) {}

  /** The refill queue. `patientId` also takes a file number. */
  @Get('refills')
  @Roles(...PHARMACY, Role.SYSTEM, Role.PRESCRIBER)
  async list(@Query() q: RefillListQuery) {
    const patientIds = q.patientId ? await this.patients.idsFor(q.patientId) : undefined;
    return this.patients.attach(await this.refills.list({ ...q, patientIds }));
  }

  /** How many refills a facility has in each status, for queue totals and paging. */
  @Get('refills/summary')
  @Roles(...PHARMACY, Role.SYSTEM, Role.PRESCRIBER)
  summary(@Query('facilityId') facilityId?: string) {
    return this.refills.summary(facilityId);
  }

  @Get('refills/:id')
  @PatientData('refill.read')
  @Roles(...PHARMACY, Role.SYSTEM, Role.PRESCRIBER)
  async get(@Param('id') id: string) {
    return this.patients.attachOne(await this.refills.get(id));
  }

  @Get('refills/:id/adherence')
  @PatientData('refill.adherence')
  @Roles(...PHARMACY, Role.PRESCRIBER)
  adherence(@Param('id') id: string) {
    return this.refills.adherence(id);
  }

  /** Opens a refill dispense order (from the pharmacy, or from CliniTrack when the patient asks). */
  @Post('refills/:id/request')
  @Roles(...PHARMACY, Role.SYSTEM)
  request(@Param('id') id: string, @Body() dto: RequestRefillDto, @CurrentActor() actor: Actor) {
    return this.refills.requestRefill(id, dto, actor);
  }

  /** Manual trigger of the daily reminder run (admin / ops). */
  @Post('refills/reminders/run')
  @HttpCode(200)
  @Roles(Role.ADMINISTRATOR)
  runReminders() {
    return this.refills.runDailyReminders();
  }

  @Get('notifications')
  @PatientData('notifications.list')
  @Roles(...PHARMACY)
  notificationsList(@Query('patientId') patientId?: string, @Query('status') status?: string) {
    return this.notifications.list({ patientId, status });
  }

  @Get('patients/:patientId/contact-preferences')
  @PatientData('contact-preferences.read')
  @Roles(...PHARMACY, Role.SYSTEM)
  getContact(@Param('patientId') patientId: string) {
    return this.notifications.getContactPreference(patientId);
  }

  /** CliniTrack keeps patient SMS contact and consent in sync here. */
  @Put('patients/:patientId/contact-preferences')
  @Roles(Role.SYSTEM, Role.PHARMACIST)
  contact(@Param('patientId') patientId: string, @Body() dto: ContactPreferenceDto, @CurrentActor() actor: Actor) {
    return this.notifications.setContactPreference(patientId, dto, actor);
  }

  @Get('facilities/:facilityId/profile')
  @Roles(Role.ADMINISTRATOR, ...PHARMACY)
  facilityProfile(@Param('facilityId') facilityId: string) {
    return this.notifications.getFacilityProfile(facilityId);
  }

  @Put('facilities/:facilityId/profile')
  @Roles(Role.ADMINISTRATOR)
  facility(@Param('facilityId') facilityId: string, @Body() dto: FacilityProfileDto, @CurrentActor() actor: Actor) {
    return this.notifications.setFacilityProfile(facilityId, dto, actor);
  }

  /** The SMS wording in force at a facility, per message and language. */
  @Get('facilities/:facilityId/sms-templates')
  @Roles(Role.ADMINISTRATOR, ...PHARMACY)
  facilityTemplates(@Param('facilityId') facilityId: string) {
    return this.notifications.effectiveTemplates(facilityId);
  }

  /** Goes back to the suite-wide or built-in wording for one message and language. */
  @Delete('facilities/:facilityId/sms-templates/:purpose/:language')
  @Roles(Role.ADMINISTRATOR)
  resetTemplate(
    @Param('facilityId') facilityId: string,
    @Param('purpose', new ParseEnumPipe(NotificationPurpose)) purpose: NotificationPurpose,
    @Param('language', new ParseEnumPipe(['en', 'sw'])) language: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.notifications.resetTemplate(facilityId, purpose, language, actor);
  }

  @Put('sms-templates')
  @Roles(Role.ADMINISTRATOR)
  template(@Body() dto: SmsTemplateDto, @CurrentActor() actor: Actor) {
    return this.notifications.upsertTemplate(dto, actor);
  }

  /**
   * Delivery reports from Africa's Talking. Set the callback URL in its
   * dashboard to …/api/v1/notifications/sms/africastalking/delivery-reports?token=<SMS_WEBHOOK_SECRET>.
   * The body is form-encoded and has more fields than we read, so it is not validated as a DTO.
   */
  @Post('notifications/sms/africastalking/delivery-reports')
  @HttpCode(200)
  @Webhook('africastalking')
  africasTalkingReport(@Body() body: Record<string, unknown>) {
    return this.notifications.africasTalkingReport(body ?? {});
  }

  /** Delivery-report webhook for the SMS gateway. */
  @Post('notifications/sms/delivery-reports')
  @HttpCode(200)
  @Roles(Role.SYSTEM)
  deliveryReport(@Body() dto: DeliveryReportDto) {
    return this.notifications.deliveryReport(dto);
  }
}
