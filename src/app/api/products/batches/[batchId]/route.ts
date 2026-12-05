import { z } from "zod";
import { isAdminRequest } from "@/lib/admin-auth";
import {
  countProductsInBatch,
  deleteProductsInBatch,
  getProductBatchImageFileIds,
  isImageKitFileInUseOutsideBatch,
  updateProductBatch,
} from "@/lib/product-repository";
import { deleteProductImage } from "@/lib/imagekit";
import { parseJsonBody } from "@/lib/api-validation";
import { productPriceSchema } from "@/lib/product-validation";

const routeParamsSchema = z.object({ batchId: z.string().uuid() }).strict();
const updateBatchSchema = z
  .object({
    price: productPriceSchema.optional(),
    inStock: z.boolean().optional(),
  })
  .strict()
  .refine((value) => value.price !== undefined || value.inStock !== undefined);
const undoBatchSchema = z
  .object({ confirmBatchId: z.string().uuid() })
  .strict();

type RouteContext = { params: Promise<{ batchId: string }> };

async function getValidBatchId(context: RouteContext): Promise<string | null> {
  const parsed = routeParamsSchema.safeParse(await context.params);
  return parsed.success ? parsed.data.batchId : null;
}

export async function PUT(request: Request, context: RouteContext) {
  if (!(await isAdminRequest(request))) {
    return Response.json({ error: "No autorizado." }, { status: 401 });
  }

  const batchId = await getValidBatchId(context);
  if (!batchId) {
    return Response.json({ error: "El lote no es válido." }, { status: 400 });
  }

  const parsedBody = await parseJsonBody(request, updateBatchSchema);
  if (!parsedBody.success) return parsedBody.response;

  try {
    if ((await countProductsInBatch(batchId)) === 0) {
      return Response.json({ error: "El lote no existe." }, { status: 404 });
    }
    await updateProductBatch(batchId, parsedBody.data);
    return Response.json({ success: true });
  } catch {
    console.error("No se pudo actualizar un lote de productos.");
    return Response.json(
      { error: "No se pudo actualizar el lote. Inténtalo de nuevo." },
      { status: 500 },
    );
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  if (!(await isAdminRequest(request))) {
    return Response.json({ error: "No autorizado." }, { status: 401 });
  }

  const batchId = await getValidBatchId(context);
  if (!batchId) {
    return Response.json({ error: "El lote no es válido." }, { status: 400 });
  }

  const parsedBody = await parseJsonBody(request, undoBatchSchema);
  if (!parsedBody.success) return parsedBody.response;
  if (parsedBody.data.confirmBatchId !== batchId) {
    return Response.json(
      { error: "La confirmación no coincide con el lote." },
      { status: 400 },
    );
  }

  let imageKitDeletionFailed = false;
  try {
    const count = await countProductsInBatch(batchId);
    if (count === 0) {
      return Response.json({ error: "El lote no existe." }, { status: 404 });
    }

    const fileIds = await getProductBatchImageFileIds(batchId);
    for (const fileId of fileIds) {
      if (!(await isImageKitFileInUseOutsideBatch(fileId, batchId))) {
        try {
          await deleteProductImage(fileId);
        } catch (error) {
          imageKitDeletionFailed = true;
          throw error;
        }
      }
    }

    const deleted = await deleteProductsInBatch(batchId);
    if (deleted === 0) {
      return Response.json({ error: "El lote no existe." }, { status: 404 });
    }
    return Response.json({ deleted });
  } catch (error) {
    const errorCode =
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof error.code === "string"
        ? error.code
        : "unknown";
    console.error("No se pudo deshacer un lote; sus productos se conservaron.", {
      errorCode,
      imageKitDeletionFailed,
    });
    return Response.json(
      {
        error: imageKitDeletionFailed
          ? "No se pudo borrar una o más fotos. El lote sigue en la base de datos; vuelve a intentarlo."
          : "No se pudo completar el deshacer. El lote sigue en la base de datos; vuelve a intentarlo.",
      },
      { status: 502 },
    );
  }
}
