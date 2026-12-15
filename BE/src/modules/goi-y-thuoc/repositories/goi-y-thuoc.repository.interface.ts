import type { Prisma } from '@prisma/client';

export const thuocUngVienSelect = {
  id: true,
  maThuoc: true,
  tenThuoc: true,
  donViTinh: true,
  moTa: true,
  trangThai: true,
  hoatChatCauThanh: {
    select: { hoatChat: { select: { id: true, tenHoatChat: true } } },
  },
  loThuoc: {
    select: {
      soLuongConLai: true,
      hanDung: true,
      trangThai: true,
    },
  },
} satisfies Prisma.ThuocSelect;

export const ungVienThuocInclude = {
  thuocThayThe: {
    select: thuocUngVienSelect,
  },
} satisfies Prisma.GoiYThuocThayTheInclude;

export type ThuocUngVienWithRelations = Prisma.ThuocGetPayload<{
  select: typeof thuocUngVienSelect;
}>;

export type UngVienThuocWithRelations = Prisma.GoiYThuocThayTheGetPayload<{
  include: typeof ungVienThuocInclude;
}>;

export interface GoiYThuocRepository {
  // Chỉ đọc ứng viên hệ thống còn hiệu lực; không cung cấp CRUD nghiệp vụ cho Trưởng khoa.
  findAllowedAlternatives(input: {
    medicineId?: number | null;
    ingredientId?: number | null;
    at: Date;
  }): Promise<UngVienThuocWithRelations[]>;

  // Đọc tất cả thuốc đang hoạt động và còn lô hợp lệ để làm nguồn ứng viên bổ sung theo chuyên khoa.
  findActiveMedicinesWithStock(input: {
    excludeMedicineId?: number | null;
    at: Date;
  }): Promise<ThuocUngVienWithRelations[]>;
}

export const GOI_Y_THUOC_REPOSITORY = Symbol('GOI_Y_THUOC_REPOSITORY');
