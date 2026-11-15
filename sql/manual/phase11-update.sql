-- Phase 11: extra product and deal pictures (gallery). Run once on TiDB before deploying the API.
CREATE TABLE IF NOT EXISTS product_gallery (
  product_id BIGINT UNSIGNED NOT NULL,
  image_id   BIGINT UNSIGNED NOT NULL,
  position   SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (product_id, image_id),
  KEY idx_pgal_order (product_id, position),
  CONSTRAINT fk_pgal_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  CONSTRAINT fk_pgal_image FOREIGN KEY (image_id) REFERENCES images(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS deal_gallery (
  deal_id  BIGINT UNSIGNED NOT NULL,
  image_id BIGINT UNSIGNED NOT NULL,
  position SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (deal_id, image_id),
  KEY idx_dgal_order (deal_id, position),
  CONSTRAINT fk_dgal_deal FOREIGN KEY (deal_id) REFERENCES deals(id) ON DELETE CASCADE,
  CONSTRAINT fk_dgal_image FOREIGN KEY (image_id) REFERENCES images(id) ON DELETE CASCADE
) ENGINE=InnoDB;
