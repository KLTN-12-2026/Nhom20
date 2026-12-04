import {
  Body,
  Controller,
  Post,
  Get,
  Param,
  Headers,
  UnauthorizedException,
  ServiceUnavailableException,
  UseGuards,
  Logger,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from '../../common/auth/authenticated-user.type';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { Roles } from '../../common/auth/roles.decorator';
import { RolesGuard } from '../../common/auth/roles.guard';
import { Permissions } from '../../common/auth/permissions.decorator';
import { SePayWebhookDto } from './dto/sepay-webhook.dto';
import { HuyHoaDonDto } from './dto/huy-hoa-don.dto';
import { ThanhToanService } from './thanh-toan.service';

@ApiTags('Thanh toan')
@Controller('thanh-toan')
export class ThanhToanController {
  private readonly logger = new Logger(ThanhToanController.name);

  constructor(private readonly thanhToanService: ThanhToanService) {}

  @Post('sepay-webhook')
  async handleWebhook(
    @Body() dto: SePayWebhookDto,
    @Headers('authorization') authHeader: string,
  ) {
    this.logger.log('[SePay Webhook] Nhận yêu cầu');

    const apiToken = process.env.SEPAY_API_TOKEN?.trim();
    // Thiếu cấu hình xác thực phải từ chối, không được xử lý thanh toán.
    if (!apiToken) {
      this.logger.warn('[SePay Webhook] Thiếu cấu hình xác thực');
      throw new ServiceUnavailableException(
        'Webhook chưa được cấu hình xác thực',
      );
    }
    if (
      authHeader !== `Apikey ${apiToken}` &&
      authHeader !== `Bearer ${apiToken}`
    ) {
      this.logger.warn('[SePay Webhook] Từ chối xác thực');
      throw new UnauthorizedException('Invalid SePay API Token');
    }
    return this.thanhToanService.handleSePayWebhook(dto);
  }

  @Get('hoa-don')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'RECEPTIONIST')
  @Permissions('HOA_DON.VIEW')
  // Chức năng: Thanh toán — xem danh sách hóa đơn
  async getInvoices() {
    return this.thanhToanService.getInvoices();
  }

  @Post('hoa-don/:id/tien-mat')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('RECEPTIONIST')
  @Permissions('HOA_DON.UPDATE')
  // Chức năng: Thanh toán — ghi nhận tiền mặt
  async collectCash(
    @Param('id') id: string,
    @Body('soTien') soTien: number,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.thanhToanService.collectCash(Number(id), soTien, user.id);
  }

  @Post('hoa-don/:id/chuyen-khoan')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('RECEPTIONIST')
  @Permissions('HOA_DON.UPDATE')
  // Chức năng: Thanh toán — ghi nhận chuyển khoản thủ công để kiểm thử API
  async collectTransfer(
    @Param('id') id: string,
    @Body('soTien') soTien: number,
    @CurrentUser() user: AuthenticatedUser,
    @Body('maGiaoDich') maGiaoDich?: string,
  ) {
    return this.thanhToanService.collectTransfer(
      Number(id),
      soTien,
      user.id,
      maGiaoDich,
    );
  }

  @Post('hoa-don/:id/huy')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Permissions('HOA_DON.DELETE')
  // Chức năng: Thanh toán — Hủy hóa đơn (bắt buộc nhập lý do)
  async cancelInvoice(
    @Param('id') id: string,
    @Body() dto: HuyHoaDonDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.thanhToanService.cancelInvoice(
      Number(id),
      dto.lyDoHuy,
      user.id,
    );
  }
}
