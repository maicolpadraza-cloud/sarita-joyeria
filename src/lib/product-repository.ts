import "server-only";

import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { db } from "@/lib/db";
import {
  ProductValidationError,
  isAllowedProductImageUrl,
  validateProductInput,
} from "@/lib/product-validation";
import type { AdminProduct, Product, ProductInput } from "@/lib/products";

interface ProductRow extends RowDataPacket {
  id: string;
  code: string;
  name: string;
  category: string;
  subcategory: string | null;
  accessoryType: string | null;
  material: string;
  closureType: string | null;
  price: number | string;
  image: string;
  imageKitFileId: string | null;
  batchId: string | null;
  description: string;
  inStock: number;
}

interface CategoryIdRow extends RowDataPacket {
  id: number;
}

function mapProductRow(
  row: ProductRow,
  includeImageKitFileId = false,
): AdminProduct {
  return validateProductInput(
    {
      id: row.id,
      code: row.code,
      name: row.name,
      category: row.category,
      subcategory: row.subcategory ?? undefined,
      accessoryType: row.accessoryType ?? undefined,
      material: row.material,
      closureType: row.closureType ?? undefined,
      price: Number(row.price),
      image: isAllowedProductImageUrl(row.image)
        ? row.image
        : "/product-placeholder.svg",
      ...(includeImageKitFileId && row.imageKitFileId
        ? { imageKitFileId: row.imageKitFileId }
        : {}),
      ...(includeImageKitFileId && row.batchId
        ? { batchId: row.batchId }
        : {}),
      description: row.description,
      inStock: Boolean(row.inStock),
    },
    { requireId: true },
  );
}

async function getCategoryId(category: string): Promise<number> {
  const [rows] = await db.execute<CategoryIdRow[]>(
    "SELECT id FROM categories WHERE name = ? LIMIT 1",
    [category],
  );

  if (!rows[0]) {
    throw new ProductValidationError(
      "La categoría seleccionada no existe en la base de datos.",
    );
  }

  return rows[0].id;
}

export async function getAllProducts(): Promise<Product[]> {
  const [rows] = await db.execute<ProductRow[]>(
    `SELECT
      p.id,
      p.code,
      p.name,
      c.name AS category,
      p.subcategory,
      p.accessory_type AS accessoryType,
      p.material,
      p.closure_type AS closureType,
      p.price,
      p.image,
      p.imagekit_file_id AS imageKitFileId,
      p.description,
      p.in_stock AS inStock
     FROM products p
     INNER JOIN categories c ON c.id = p.category_id
     ORDER BY p.created_at DESC, p.id ASC`,
  );
  return rows.map((row) => mapProductRow(row));
}

export async function getAdminProducts(): Promise<AdminProduct[]> {
  const [rows] = await db.execute<ProductRow[]>(
    `SELECT
      p.id,
      p.code,
      p.name,
      c.name AS category,
      p.subcategory,
      p.accessory_type AS accessoryType,
      p.material,
      p.closure_type AS closureType,
      p.price,
      p.image,
      p.imagekit_file_id AS imageKitFileId,
      p.batch_id AS batchId,
      p.description,
      p.in_stock AS inStock
     FROM products p
     INNER JOIN categories c ON c.id = p.category_id
     ORDER BY p.created_at DESC, p.id ASC`,
  );
  return rows.map((row) => mapProductRow(row, true));
}

export async function getProductById(id: string): Promise<AdminProduct | null> {
  const [rows] = await db.execute<ProductRow[]>(
    `SELECT
      p.id,
      p.code,
      p.name,
      c.name AS category,
      p.subcategory,
      p.accessory_type AS accessoryType,
      p.material,
      p.closure_type AS closureType,
      p.price,
      p.image,
      p.imagekit_file_id AS imageKitFileId,
      p.batch_id AS batchId,
      p.description,
      p.in_stock AS inStock
     FROM products p
     INNER JOIN categories c ON c.id = p.category_id
     WHERE p.id = ? LIMIT 1`,
    [id],
  );
  return rows[0] ? mapProductRow(rows[0]) : null;
}

export async function getAdminProductById(
  id: string,
): Promise<AdminProduct | null> {
  const [rows] = await db.execute<ProductRow[]>(
    `SELECT
      p.id,
      p.code,
      p.name,
      c.name AS category,
      p.subcategory,
      p.accessory_type AS accessoryType,
      p.material,
      p.closure_type AS closureType,
      p.price,
      p.image,
      p.imagekit_file_id AS imageKitFileId,
      p.batch_id AS batchId,
      p.description,
      p.in_stock AS inStock
     FROM products p
     INNER JOIN categories c ON c.id = p.category_id
     WHERE p.id = ? LIMIT 1`,
    [id],
  );
  return rows[0] ? mapProductRow(rows[0], true) : null;
}

export async function getImageKitFileId(id: string): Promise<string | null> {
  const [rows] = await db.execute<Array<RowDataPacket & { imageKitFileId: string | null }>>(
    "SELECT imagekit_file_id AS imageKitFileId FROM products WHERE id = ? LIMIT 1",
    [id],
  );
  return rows[0]?.imageKitFileId ?? null;
}

export async function isImageKitFileInUse(fileId: string): Promise<boolean> {
  const [rows] = await db.execute<Array<RowDataPacket & { id: string }>>(
    "SELECT id FROM products WHERE imagekit_file_id = ? LIMIT 1",
    [fileId],
  );
  return rows.length > 0;
}

export class ProductCodeGenerationError extends Error {
  constructor() {
    super("Could not allocate a unique product code after multiple attempts.");
    this.name = "ProductCodeGenerationError";
  }
}

export class ProductCodeConflictError extends Error {
  constructor() {
    super("A product code conflict prevented this product from being created.");
    this.name = "ProductCodeConflictError";
  }
}

export class ProductIdConflictError extends Error {
  constructor() {
    super("The product ID is already associated with different product data.");
    this.name = "ProductIdConflictError";
  }
}

async function getNextProductCode(): Promise<string> {
  const [rows] = await db.execute<
    Array<RowDataPacket & { maximumCode: number | string | null }>
  >(
    `SELECT MAX(CAST(SUBSTRING(code, 4) AS UNSIGNED)) AS maximumCode
     FROM products
     WHERE code REGEXP '^SJ-[0-9]{4,}$'`,
  );
  const maximumCode = Number(rows[0]?.maximumCode ?? 0);
  if (!Number.isSafeInteger(maximumCode) || maximumCode < 0) {
    throw new ProductCodeGenerationError();
  }

  const nextNumber = maximumCode + 1;
  const code = `SJ-${String(nextNumber).padStart(4, "0")}`;
  if (code.length > 20) {
    throw new ProductCodeGenerationError();
  }
  return code;
}

function isDuplicateEntryError(
  error: unknown,
): error is Error & { code: string } {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ER_DUP_ENTRY"
  );
}

export async function createProduct(
  product: ProductInput & { id: string },
): Promise<AdminProduct> {
  const categoryId = await getCategoryId(product.category);
  const existing = await getAdminProductById(product.id);
  if (existing) {
    if (matchesProductInput(existing, product)) return existing;
    throw new ProductIdConflictError();
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    const code = await getNextProductCode();
    try {
      await db.execute<ResultSetHeader>(
        `INSERT INTO products
          (id, code, name, category_id, subcategory, accessory_type, material,
           closure_type, price, image, imagekit_file_id, batch_id, description,
           in_stock)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          product.id,
          code,
          product.name,
          categoryId,
          product.subcategory ?? null,
          product.accessoryType ?? null,
          product.material,
          product.closureType ?? null,
          product.price,
          product.image,
          product.imageKitFileId ?? null,
          product.batchId ?? null,
          product.description,
          product.inStock ? 1 : 0,
        ],
      );
      return { ...product, code };
    } catch (error) {
      if (!isDuplicateEntryError(error)) throw error;

      const existingProduct = await getAdminProductById(product.id);
      if (existingProduct) {
        if (matchesProductInput(existingProduct, product)) return existingProduct;
        throw new ProductIdConflictError();
      }

      const [rows] = await db.execute<
        Array<RowDataPacket & { id: string }>
      >("SELECT id FROM products WHERE code = ? LIMIT 1", [code]);
      if (rows.length === 0) throw error;
    }
  }

  throw new ProductCodeConflictError();
}

function matchesProductInput(
  existing: AdminProduct,
  product: ProductInput,
): boolean {
  return (
    existing.name === product.name &&
    existing.category === product.category &&
    existing.subcategory === product.subcategory &&
    existing.accessoryType === product.accessoryType &&
    existing.material === product.material &&
    existing.closureType === product.closureType &&
    existing.price === product.price &&
    existing.image === product.image &&
    existing.imageKitFileId === product.imageKitFileId &&
    existing.batchId === product.batchId &&
    existing.description === product.description &&
    existing.inStock === product.inStock
  );
}

export async function updateProduct(
  id: string,
  product: ProductInput,
): Promise<AdminProduct | null> {
  const categoryId = await getCategoryId(product.category);
  await db.execute<ResultSetHeader>(
    `UPDATE products
     SET name = ?, category_id = ?, subcategory = ?, accessory_type = ?,
         material = ?, closure_type = ?, price = ?, image = ?,
         imagekit_file_id = ?,
         description = ?, in_stock = ?
     WHERE id = ?`,
    [
      product.name,
      categoryId,
      product.subcategory ?? null,
      product.accessoryType ?? null,
      product.material,
      product.closureType ?? null,
      product.price,
      product.image,
      product.imageKitFileId ?? null,
      product.description,
      product.inStock ? 1 : 0,
      id,
    ],
  );

  return getProductById(id);
}

export async function deleteProduct(id: string): Promise<boolean> {
  const [result] = await db.execute<ResultSetHeader>(
    "DELETE FROM products WHERE id = ?",
    [id],
  );
  return result.affectedRows > 0;
}

export interface ProductBatchSummary {
  batchId: string;
  name: string;
  category: string;
  count: number;
  minPrice: number;
  maxPrice: number;
  inStock: boolean | null;
  createdAt: Date;
}

export async function getRecentProductBatches(
  limit = 50,
): Promise<ProductBatchSummary[]> {
  const [rows] = await db.execute<
    Array<
      RowDataPacket & {
        batchId: string;
        name: string;
        category: string;
        count: number | string;
        minPrice: number | string;
        maxPrice: number | string;
        minInStock: number;
        maxInStock: number;
        createdAt: Date;
      }
    >
  >(
    `SELECT p.batch_id AS batchId,
            MAX(p.name) AS name,
            MAX(c.name) AS category,
            COUNT(*) AS count,
            MIN(p.price) AS minPrice,
            MAX(p.price) AS maxPrice,
            MIN(p.in_stock) AS minInStock,
            MAX(p.in_stock) AS maxInStock,
            MIN(p.created_at) AS createdAt
     FROM products p
     INNER JOIN categories c ON c.id = p.category_id
     WHERE p.batch_id IS NOT NULL
     GROUP BY p.batch_id
     ORDER BY MAX(p.created_at) DESC
     LIMIT ?`,
    [limit],
  );
  return rows.map((row) => ({
    batchId: row.batchId,
    name: row.name,
    category: row.category,
    count: Number(row.count),
    minPrice: Number(row.minPrice),
    maxPrice: Number(row.maxPrice),
    inStock: row.minInStock === row.maxInStock ? Boolean(row.minInStock) : null,
    createdAt: row.createdAt,
  }));
}

export async function getProductBatchImageFileIds(
  batchId: string,
): Promise<string[]> {
  const [rows] = await db.execute<
    Array<RowDataPacket & { fileId: string }>
  >(
    `SELECT DISTINCT imagekit_file_id AS fileId
     FROM products
     WHERE batch_id = ? AND imagekit_file_id IS NOT NULL`,
    [batchId],
  );
  return rows.map((row) => row.fileId);
}

export async function isImageKitFileInUseOutsideBatch(
  fileId: string,
  batchId: string,
): Promise<boolean> {
  const [rows] = await db.execute<Array<RowDataPacket & { id: string }>>(
    `SELECT id
     FROM products
     WHERE imagekit_file_id = ?
       AND (batch_id IS NULL OR batch_id <> ?)
     LIMIT 1`,
    [fileId, batchId],
  );
  return rows.length > 0;
}

export async function countProductsInBatch(batchId: string): Promise<number> {
  const [rows] = await db.execute<
    Array<RowDataPacket & { count: number | string }>
  >("SELECT COUNT(*) AS count FROM products WHERE batch_id = ?", [batchId]);
  return Number(rows[0]?.count ?? 0);
}

export async function updateProductBatch(
  batchId: string,
  updates: { price?: number; inStock?: boolean },
): Promise<void> {
  const assignments: string[] = [];
  const values: (number | string)[] = [];
  if (updates.price !== undefined) {
    assignments.push("price = ?");
    values.push(updates.price);
  }
  if (updates.inStock !== undefined) {
    assignments.push("in_stock = ?");
    values.push(updates.inStock ? 1 : 0);
  }

  if (assignments.length === 0) return;
  values.push(batchId);
  await db.execute<ResultSetHeader>(
    `UPDATE products SET ${assignments.join(", ")} WHERE batch_id = ?`,
    values,
  );
}

export async function deleteProductsInBatch(
  batchId: string,
): Promise<number> {
  const [result] = await db.execute<ResultSetHeader>(
    "DELETE FROM products WHERE batch_id = ?",
    [batchId],
  );
  return result.affectedRows;
}
