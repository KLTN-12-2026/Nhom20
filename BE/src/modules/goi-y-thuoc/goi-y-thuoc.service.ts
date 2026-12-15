import { Inject, Injectable } from '@nestjs/common';
import { TrangThaiChung } from '@prisma/client';

import {
  GOI_Y_THUOC_REPOSITORY,
  type GoiYThuocRepository,
  type ThuocUngVienWithRelations,
} from './repositories/goi-y-thuoc.repository.interface';

export type UngVienThuocThayThe = {
  suggestionId: number;
  medicineId: number;
  medicineCode: string;
  medicineName: string;
  unit: string;
  activeIngredients: string[];
  availableQuantity: number;
  professionalNote: string | null;
};

const MAX_CANDIDATE_POOL = 30;

function normalizeText(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .toLowerCase()
    .trim();
}

function shuffleItems<T>(items: T[]): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [result[index], result[swapIndex]] = [result[swapIndex], result[index]];
  }
  return result;
}

@Injectable()
export class GoiYThuocService {
  constructor(
    @Inject(GOI_Y_THUOC_REPOSITORY)
    private readonly repository: GoiYThuocRepository,
  ) {}

  // Lấy ứng viên từ nguồn hệ thống (ưu tiên bảng gợi ý, bổ sung từ toàn bộ thuốc hợp lệ trong DB).
  async findAllowedAlternatives(input: {
    medicineId?: number | null;
    ingredientId?: number | null;
    patientAllergies?: Array<{
      medicineId?: number | null;
      ingredientId?: number | null;
      agent: string;
    }>;
  }): Promise<UngVienThuocThayThe[]> {
    const now = new Date();
    const candidates = await this.repository.findAllowedAlternatives({
      medicineId: input.medicineId,
      ingredientId: input.ingredientId,
      at: now,
    });
    const allergyMedicineIds = new Set(
      input.patientAllergies?.flatMap((item) =>
        item.medicineId ? [item.medicineId] : [],
      ) ?? [],
    );
    const allergyIngredientIds = new Set(
      input.patientAllergies?.flatMap((item) =>
        item.ingredientId ? [item.ingredientId] : [],
      ) ?? [],
    );
    const allergyTexts = (input.patientAllergies ?? [])
      .map((item) => normalizeText(item.agent))
      .filter((item) => item.length >= 4);

    const isSafeMedicine = (medicine: ThuocUngVienWithRelations) => {
      if (medicine.trangThai !== TrangThaiChung.DANG_HOAT_DONG) return false;
      if (input.medicineId && medicine.id === input.medicineId) return false;
      if (allergyMedicineIds.has(medicine.id)) return false;
      const ingredientNames = medicine.hoatChatCauThanh.map(
        (link) => link.hoatChat.tenHoatChat,
      );
      if (
        medicine.hoatChatCauThanh.some((link) =>
          allergyIngredientIds.has(link.hoatChat.id),
        )
      ) {
        return false;
      }
      const searchable = [medicine.tenThuoc, ...ingredientNames]
        .map(normalizeText)
        .join(' ');
      if (allergyTexts.some((allergy) => searchable.includes(allergy))) {
        return false;
      }
      return medicine.loThuoc.some(
        (lot) =>
          lot.trangThai === TrangThaiChung.DANG_HOAT_DONG &&
          lot.hanDung >= now &&
          lot.soLuongConLai > 0,
      );
    };

    const toCandidate = (
      medicine: ThuocUngVienWithRelations,
      suggestionId: number,
      professionalNote: string | null,
    ): UngVienThuocThayThe => {
      const validLots = medicine.loThuoc.filter(
        (lot) =>
          lot.trangThai === TrangThaiChung.DANG_HOAT_DONG &&
          lot.hanDung >= now &&
          lot.soLuongConLai > 0,
      );
      return {
        suggestionId,
        medicineId: medicine.id,
        medicineCode: medicine.maThuoc,
        medicineName: medicine.tenThuoc,
        unit: medicine.donViTinh,
        activeIngredients: medicine.hoatChatCauThanh.map(
          (link) => link.hoatChat.tenHoatChat,
        ),
        availableQuantity: validLots.reduce(
          (sum, lot) => sum + lot.soLuongConLai,
          0,
        ),
        professionalNote,
      };
    };

    const deduped = new Map<number, UngVienThuocThayThe>();
    for (const item of candidates) {
      if (!isSafeMedicine(item.thuocThayThe)) continue;
      if (!deduped.has(item.thuocThayThe.id)) {
        deduped.set(
          item.thuocThayThe.id,
          toCandidate(item.thuocThayThe, item.id, item.ghiChuChuyenMon),
        );
      }
    }

    // Khi bảng gợi ý chưa đủ 3 thuốc, lấy thêm thuốc an toàn từ toàn bộ kho thuốc để Gemini chọn theo khoa.
    if (deduped.size < 3) {
      const allMedicines = await this.repository.findActiveMedicinesWithStock({
        excludeMedicineId: input.medicineId,
        at: now,
      });
      for (const medicine of shuffleItems(allMedicines)) {
        if (deduped.size >= MAX_CANDIDATE_POOL) break;
        if (deduped.has(medicine.id) || !isSafeMedicine(medicine)) continue;
        deduped.set(medicine.id, toCandidate(medicine, medicine.id, medicine.moTa));
      }
    }

    return [...deduped.values()];
  }
}
