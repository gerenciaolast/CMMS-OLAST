import { Controller, Get, HttpStatus, Module, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Audit, AuthUser, CurrentUser, RequirePermissions } from '../../common/auth.decorators';
import { AppError } from '../../common/errors';
import { VehiclesModule } from '../vehicles/vehicles.module';
import { TelematicsService } from './telematics.service';
import { IturanMailService } from './ituran-mail.service';

@ApiTags('telematics')
@ApiBearerAuth()
@Controller('telematics')
export class TelematicsController {
  constructor(private readonly svc: TelematicsService, private readonly mail: IturanMailService) {}

  /** Estado de la lectura automática del correo y último reporte procesado. */
  @RequirePermissions('vehicle.view')
  @Get('status')
  async status(@CurrentUser() u: AuthUser) {
    return { mail: this.mail.status(), last: await this.svc.lastProcessed(u.organizationId) };
  }

  @RequirePermissions('vehicle.view')
  @Get('imports')
  imports(@CurrentUser() u: AuthUser) {
    return this.svc.history(u.organizationId);
  }

  /** Subir a mano el reporte de Ituran (Vehicles_Management.xls), p. ej. si el correo no llegó. */
  @RequirePermissions('vehicle.change_status')
  @Audit('ituran_report')
  @ApiConsumes('multipart/form-data')
  @Post('ituran-report')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  async upload(@CurrentUser() u: AuthUser, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new AppError('FILE_REQUIRED', 'Adjunte el reporte de Ituran (.xls o .xlsx)');
    if (!/\.xlsx?$/i.test(file.originalname)) throw new AppError('INVALID_FILE', 'El archivo debe ser el Excel del reporte de Ituran', HttpStatus.UNSUPPORTED_MEDIA_TYPE);
    return this.svc.importReport(u.organizationId, file.buffer, { source: 'ituran_upload', receivedAt: new Date(), filename: file.originalname, userId: u.id });
  }

  /** Revisar el correo ahora (sin esperar la revisión programada). */
  @RequirePermissions('vehicle.change_status')
  @Audit('ituran_check_mail')
  @Post('check-mail')
  async checkMail(@CurrentUser() u: AuthUser) {
    if (!this.mail.configured) throw new AppError('MAIL_NOT_CONFIGURED', 'La lectura del correo no está configurada en el servidor (ITURAN_MAIL_USER / ITURAN_MAIL_PASSWORD)', HttpStatus.SERVICE_UNAVAILABLE);
    return this.mail.check(u.organizationId);
  }
}

@Module({ imports: [VehiclesModule], controllers: [TelematicsController], providers: [TelematicsService, IturanMailService] })
export class TelematicsModule {}
