-- Unseen loss is a balancing figure, not a measured by-product. When the sheet
-- records outputs that exceed the raw used (or records a negative unseen cell,
-- as on rows 119/143/167), the row is balanced by letting unseen go negative
-- instead of silently changing the measured outputs. The eight measured
-- by-products stay non-negative.
ALTER TABLE public.daily_cleaning_logs
  DROP CONSTRAINT IF EXISTS chk_cleaning_byproducts_nonneg;
ALTER TABLE public.daily_cleaning_logs
  ADD CONSTRAINT chk_cleaning_byproducts_nonneg CHECK (
    red_gum_kg >= 0 AND danger_kg >= 0 AND stone_gum_kg >= 0 AND tsaki_kg >= 0
    AND dust_kg >= 0 AND grade_3_kg >= 0 AND powder_kg >= 0 AND grade_2_special_kg >= 0
  );
ALTER TABLE public.daily_cleaning_logs
  ADD CONSTRAINT chk_cleaning_unseen_not_fabricated CHECK (
    unseen_loss_kg >= -raw_used_kg
  );
