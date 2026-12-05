"use client";

import { upload as uploadToImageKit } from "@imagekit/next";
import {
  ArrowLeft,
  Check,
  FolderOpen,
  ImagePlus,
  LoaderCircle,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import Link from "next/link";
import Image from "next/image";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import {
  categories,
  getAllowedProductMaterials,
  materialLabels,
  type AdminProduct,
  type ClosureType,
  type MasculineAccessoryType,
  type ProductCategory,
  type ProductInput,
  type ProductMaterial,
  type ProductSubcategory,
} from "@/lib/products";
import {
  productInputSchema,
  productPriceSchema,
} from "@/lib/product-validation";
import { prepareProductImage } from "@/lib/prepare-product-image";
import {
  deletePendingImageKitFile,
  ProductsApiError,
  saveProduct,
} from "@/lib/products-api";

const MAX_BATCH_PHOTOS = 60;

const productCategories = categories.filter(
  (category): category is ProductCategory => category !== "Todos",
);
const closureTypes: ClosureType[] = ["Mariposa", "Tapa Plana", "Argolla"];
const accessoryTypes: MasculineAccessoryType[] = [
  "Cadenas",
  "Pulseras",
  "Anillos",
  "Billeteras",
];
const subcategories: ProductSubcategory[] = ["Iniciales"];

type PhotoStatus = "pending" | "uploading" | "ready" | "done" | "error";
type BatchPhoto = {
  id: string;
  productId: string;
  file: File | null;
  name: string;
  size: number;
  lastModified: number;
  previewUrl: string;
  imageUrl?: string;
  fileId?: string;
  productCreated: boolean;
  code?: string;
  status: PhotoStatus;
  error?: string;
};

type BatchSettings = {
  category: ProductCategory;
  subcategory: ProductSubcategory | "";
  accessoryType: MasculineAccessoryType | "";
  closureType: ClosureType | "";
  material: ProductMaterial | "";
  name: string;
  price: string;
  description: string;
  inStock: boolean;
};

type RecentBatch = {
  batchId: string;
  name: string;
  category: string;
  count: number;
  minPrice: number;
  maxPrice: number;
  inStock: boolean | null;
  createdAt: string;
};

type UploadAuth = {
  token: string;
  signature: string;
  expire: number;
  publicKey: string;
};

function createInitialSettings(): BatchSettings {
  return {
    category: "Aritos",
    subcategory: "",
    accessoryType: "",
    closureType: "",
    material: "",
    name: "Aritos",
    price: "",
    description: "",
    inStock: true,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getAllowedMaterials(
  settings: BatchSettings,
): readonly ProductMaterial[] {
  if (settings.category === "Varones" && !settings.accessoryType) return [];
  return getAllowedProductMaterials(
    settings.category,
    settings.subcategory || undefined,
    settings.accessoryType || undefined,
  );
}

function getDefaultMaterial(
  category: ProductCategory,
  subcategory?: ProductSubcategory,
  accessoryType?: MasculineAccessoryType,
): ProductMaterial | "" {
  const allowed = getAllowedProductMaterials(
    category,
    subcategory,
    accessoryType,
  );
  return allowed.length === 1 ? allowed[0] : "";
}

function getDuplicateKey(file: File): string {
  return `${file.name.trim().toLocaleLowerCase()}|${file.size}|${file.lastModified}`;
}

function getPhotoDuplicateKey(photo: BatchPhoto): string {
  return `${photo.name.trim().toLocaleLowerCase()}|${photo.size}|${photo.lastModified}`;
}

function formatPrice(price: number): string {
  return `Bs ${price.toLocaleString("es-BO", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "No se pudo completar esta foto.";
}

async function fetchUploadAuth(): Promise<UploadAuth> {
  const response = await fetch("/api/imagekit/auth", {
    method: "POST",
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  const payload: unknown = await response.json();
  if (
    !response.ok ||
    !isRecord(payload) ||
    typeof payload.token !== "string" ||
    typeof payload.signature !== "string" ||
    typeof payload.expire !== "number" ||
    typeof payload.publicKey !== "string"
  ) {
    const message =
      isRecord(payload) && typeof payload.error === "string"
        ? payload.error
        : "No se pudo preparar la carga segura de la foto.";
    throw new Error(message);
  }
  return {
    token: payload.token,
    signature: payload.signature,
    expire: payload.expire,
    publicKey: payload.publicKey,
  };
}

async function requestBatchApi(
  batchId: string,
  method: "PUT" | "DELETE",
  body: unknown,
): Promise<unknown> {
  const response = await fetch(
    `/api/products/batches/${encodeURIComponent(batchId)}`,
    {
      method,
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    },
  );
  const payload: unknown = await response.json();
  if (!response.ok) {
    const message =
      isRecord(payload) && typeof payload.error === "string"
        ? payload.error
        : "No se pudo completar la acción del lote.";
    throw new ProductsApiError(message, response.status);
  }
  return payload;
}

export default function BatchUploadPage() {
  const [settings, setSettings] = useState(createInitialSettings);
  const [photos, setPhotos] = useState<BatchPhoto[]>([]);
  const [batches, setBatches] = useState<RecentBatch[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [hasStarted, setHasStarted] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isLoadingBatches, setIsLoadingBatches] = useState(true);
  const [isUpdatingBatch, setIsUpdatingBatch] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [batchError, setBatchError] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const photosRef = useRef<BatchPhoto[]>([]);
  const cancelRequestedRef = useRef(false);
  const batchIdRef = useRef<string | null>(null);
  const baseProductRef = useRef<ProductInput | null>(null);

  const publishPhotos = useCallback((next: BatchPhoto[]) => {
    photosRef.current = next;
    setPhotos(next);
  }, []);

  const updatePhoto = useCallback(
    (id: string, patch: Partial<BatchPhoto>) => {
      publishPhotos(
        photosRef.current.map((photo) =>
          photo.id === id ? { ...photo, ...patch } : photo,
        ),
      );
    },
    [publishPhotos],
  );

  const loadBatches = useCallback(async () => {
    try {
      const response = await fetch("/api/products/batches", {
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
      const payload: unknown = await response.json();
      if (!response.ok || !isRecord(payload) || !Array.isArray(payload.batches)) {
        const message =
          isRecord(payload) && typeof payload.error === "string"
            ? payload.error
            : "No se pudieron cargar los lotes recientes.";
        throw new Error(message);
      }

      const parsed = payload.batches.filter(
        (batch): batch is RecentBatch =>
          isRecord(batch) &&
          typeof batch.batchId === "string" &&
          typeof batch.name === "string" &&
          typeof batch.category === "string" &&
          typeof batch.count === "number" &&
          typeof batch.minPrice === "number" &&
          typeof batch.maxPrice === "number" &&
          (typeof batch.inStock === "boolean" || batch.inStock === null) &&
          typeof batch.createdAt === "string",
      );
      setBatches(parsed);
    } catch (loadError) {
      setBatchError(getErrorMessage(loadError));
    } finally {
      setIsLoadingBatches(false);
    }
  }, []);

  useEffect(() => {
    folderInputRef.current?.setAttribute("webkitdirectory", "");
    const timer = window.setTimeout(() => {
      void loadBatches();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadBatches]);

  useEffect(() => {
    if (!isRunning) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isRunning]);

  useEffect(
    () => () => {
      for (const photo of photosRef.current) {
        if (photo.previewUrl.startsWith("blob:")) {
          URL.revokeObjectURL(photo.previewUrl);
        }
      }
    },
    [],
  );

  function addPhotos(files: File[]) {
    if (isRunning || hasStarted) return;
    setError("");
    setNotice("");

    const current = photosRef.current;
    const knownKeys = new Set(current.map(getPhotoDuplicateKey));
    let duplicateCount = 0;
    const uniqueFiles: File[] = [];
    for (const file of files) {
      const key = getDuplicateKey(file);
      if (knownKeys.has(key)) {
        duplicateCount += 1;
        continue;
      }
      knownKeys.add(key);
      uniqueFiles.push(file);
    }

    const remaining = Math.max(0, MAX_BATCH_PHOTOS - current.length);
    const accepted = uniqueFiles.slice(0, remaining);
    const next = [
      ...current,
      ...accepted.map((file): BatchPhoto => ({
        id: crypto.randomUUID(),
        productId: crypto.randomUUID(),
        file,
        name: file.name,
        size: file.size,
        lastModified: file.lastModified,
        previewUrl: URL.createObjectURL(file),
        productCreated: false,
        status: "pending",
      })),
    ];
    publishPhotos(next);

    const messages = [];
    if (duplicateCount > 0) {
      messages.push(
        `Se omitieron ${duplicateCount} foto(s) duplicada(s) por nombre, peso y fecha.`,
      );
    }
    if (accepted.length < uniqueFiles.length) {
      messages.push(`El máximo permitido es ${MAX_BATCH_PHOTOS} fotos por lote.`);
    }
    if (messages.length > 0) setNotice(messages.join(" "));
  }

  function handlePhotoSelection(event: ChangeEvent<HTMLInputElement>) {
    addPhotos(Array.from(event.currentTarget.files ?? []));
    event.currentTarget.value = "";
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    if (!isRunning) setIsDragging(true);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(false);
    if (!isRunning) addPhotos(Array.from(event.dataTransfer.files));
  }

  function changeCategory(value: string) {
    const category = productCategories.find((item) => item === value);
    if (!category) return;
    setSettings((current) => ({
      ...current,
      category,
      name:
        !current.name.trim() || current.name === current.category
          ? category
          : current.name,
      subcategory: "",
      accessoryType: "",
      closureType: "",
      material: getDefaultMaterial(category),
    }));
  }

  function changeSubcategory(value: string) {
    const subcategory = subcategories.find((item) => item === value) ?? "";
    setSettings((current) => ({
      ...current,
      subcategory,
      material: getDefaultMaterial(
        current.category,
        subcategory || undefined,
        current.accessoryType || undefined,
      ),
    }));
  }

  function changeAccessoryType(value: string) {
    const accessoryType = accessoryTypes.find((item) => item === value) ?? "";
    setSettings((current) => ({
      ...current,
      accessoryType,
      material: getDefaultMaterial(
        current.category,
        current.subcategory || undefined,
        accessoryType || undefined,
      ),
    }));
  }

  function changeMaterial(value: string) {
    const material = getAllowedMaterials(settings).find(
      (item) => item === value,
    );
    setSettings((current) => ({ ...current, material: material ?? "" }));
  }

  function parseProductPrice(): number | null {
    const normalized = settings.price.trim().replace(",", ".");
    if (!normalized) return null;
    const price = Number(normalized);
    return productPriceSchema.safeParse(price).success ? price : null;
  }

  function validateSettings(batchId: string): ProductInput | null {
    const price = parseProductPrice();
    if (price === null) {
      setError("Ingresa un precio entre Bs 0 y Bs 99.999.999,99 con máximo 2 decimales.");
      return null;
    }
    const draft = productInputSchema.safeParse({
      id: crypto.randomUUID(),
      batchId,
      name: settings.name,
      category: settings.category,
      ...(settings.subcategory ? { subcategory: settings.subcategory } : {}),
      ...(settings.accessoryType
        ? { accessoryType: settings.accessoryType }
        : {}),
      ...(settings.closureType ? { closureType: settings.closureType } : {}),
      material: settings.material,
      price,
      image: "https://ik.imagekit.io/saritajoyeria/sarita/productos/validation.webp",
      imageKitFileId: "validation-file",
      description: settings.description,
      inStock: settings.inStock,
    });
    if (!draft.success) {
      setError(draft.error.issues[0]?.message ?? "Revisa los datos del lote.");
      return null;
    }
    return draft.data;
  }

  async function uploadPhoto(photo: BatchPhoto): Promise<{
    imageUrl: string;
    fileId: string;
  }> {
    if (!photo.file) {
      throw new Error("No se encontró la foto original para cargar.");
    }
    const preparedImage = await prepareProductImage(photo.file);
    const auth = await fetchUploadAuth();
    const extension = preparedImage.type === "image/webp" ? ".webp" : ".jpg";
    const uploaded = await uploadToImageKit({
      file: preparedImage,
      fileName: `${crypto.randomUUID()}${extension}`,
      folder: "/sarita/productos",
      useUniqueFileName: false,
      token: auth.token,
      signature: auth.signature,
      expire: auth.expire,
      publicKey: auth.publicKey,
    });
    if (!uploaded.fileId || !uploaded.url) {
      throw new Error("ImageKit no confirmó la carga de la foto.");
    }
    return { imageUrl: uploaded.url, fileId: uploaded.fileId };
  }

  async function createProductWithRetry(input: ProductInput): Promise<AdminProduct> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return (await saveProduct(input)).product;
      } catch (createError) {
        if (
          !(createError instanceof ProductsApiError) ||
          createError.status !== 409 ||
          attempt === 2
        ) {
          throw createError;
        }
        await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
      }
    }
    throw new Error("No se pudo resolver el conflicto del código del producto.");
  }

  async function processPhotos(
    photoIds: string[],
    batchId: string,
    baseProduct: ProductInput,
  ) {
    setIsRunning(true);
    setHasStarted(true);
    setError("");
    setNotice("");
    cancelRequestedRef.current = false;

    let createQueue = Promise.resolve();
    async function createSequentially<T>(create: () => Promise<T>): Promise<T> {
      const previous = createQueue;
      let release = () => {};
      const currentTurn = new Promise<void>((resolve) => {
        release = resolve;
      });
      createQueue = previous.then(() => currentTurn);
      await previous;
      try {
        return await create();
      } finally {
        release();
      }
    }

    let cursor = 0;
    async function worker() {
      while (cursor < photoIds.length && !cancelRequestedRef.current) {
        const photoId = photoIds[cursor];
        cursor += 1;
        let photo = photosRef.current.find((item) => item.id === photoId);
        if (!photo || photo.productCreated) continue;

        updatePhoto(photo.id, { status: "uploading", error: undefined });
        try {
          if (!photo.imageUrl || !photo.fileId) {
            const uploaded = await uploadPhoto(photo);
            if (photo.previewUrl.startsWith("blob:")) {
              URL.revokeObjectURL(photo.previewUrl);
            }
            updatePhoto(photo.id, {
              imageUrl: uploaded.imageUrl,
              fileId: uploaded.fileId,
              previewUrl: uploaded.imageUrl,
              file: null,
              status: "ready",
            });
          }

          photo = photosRef.current.find((item) => item.id === photoId);
          if (!photo?.imageUrl || !photo.fileId) {
            throw new Error("No se pudo conservar la foto cargada para el reintento.");
          }

          const input: ProductInput = {
            ...baseProduct,
            id: photo.productId,
            image: photo.imageUrl,
            imageKitFileId: photo.fileId,
          };
          const product = await createSequentially(() =>
            createProductWithRetry(input),
          );
          updatePhoto(photoId, {
            productCreated: true,
            code: product.code,
            status: "done",
            file: null,
            error: undefined,
          });
        } catch (photoError) {
          updatePhoto(photoId, {
            status: "error",
            error: getErrorMessage(photoError),
          });
        }
      }
    }

    try {
      await Promise.all(
        Array.from(
          { length: Math.min(2, photoIds.length) },
          () => worker(),
        ),
      );
    } finally {
      setIsRunning(false);
    }

    const finalPhotos = photosRef.current;
    const completed = finalPhotos.filter((photo) => photo.productCreated).length;
    const failed = finalPhotos.filter((photo) => photo.status === "error").length;
    const remaining = finalPhotos.filter(
      (photo) => photo.status === "pending",
    ).length;
    if (cancelRequestedRef.current) {
      setNotice(
        `Cancelación completada: ${completed}/${finalPhotos.length} productos creados. Puedes continuar el lote cuando quieras.`,
      );
    } else if (failed > 0) {
      setError(
        `${failed} foto(s) fallaron. Los productos creados se conservaron; puedes reintentar las fallidas.`,
      );
    } else if (remaining === 0 && completed > 0) {
      setNotice(`Lote listo: ${completed} producto(s) creados.`);
      await loadBatches();
    }
  }

  function handleStartBatch() {
    if (photosRef.current.length === 0 || isRunning) return;
    setError("");
    const batchId = batchIdRef.current ?? crypto.randomUUID();
    const validated = validateSettings(batchId);
    if (!validated) return;

    const pending = photosRef.current.filter(
      (photo) => !photo.productCreated && photo.status !== "error",
    );
    if (pending.length === 0) {
      setError("No hay fotos pendientes para crear productos.");
      return;
    }

    const price = validated.price;
    const materialLabel = validated.material
      ? materialLabels[validated.material]
      : "Material pendiente";
    const summary = `${pending.length} producto(s): ${validated.name}, ${materialLabel}, ${formatPrice(price)}.`;
    if (!window.confirm(`¿Confirmas la carga de este lote?\n\n${summary}`)) {
      return;
    }
    batchIdRef.current = batchId;
    baseProductRef.current = validated;
    void processPhotos(
      pending.map((photo) => photo.id),
      batchId,
      validated,
    );
  }

  function handleContinueBatch() {
    const batchId = batchIdRef.current;
    const baseProduct = baseProductRef.current;
    if (!batchId || !baseProduct || isRunning) return;
    const pending = photosRef.current.filter(
      (photo) => !photo.productCreated && photo.status === "pending",
    );
    if (pending.length > 0) {
      void processPhotos(
        pending.map((photo) => photo.id),
        batchId,
        baseProduct,
      );
    }
  }

  function handleRetryFailed() {
    const batchId = batchIdRef.current;
    const baseProduct = baseProductRef.current;
    if (!batchId || !baseProduct || isRunning) return;
    const failed = photosRef.current.filter(
      (photo) => !photo.productCreated && photo.status === "error",
    );
    if (failed.length > 0) {
      void processPhotos(
        failed.map((photo) => photo.id),
        batchId,
        baseProduct,
      );
    }
  }

  async function removePhoto(photo: BatchPhoto) {
    if (isRunning || photo.productCreated) return;
    if (photo.fileId) {
      try {
        await deletePendingImageKitFile(photo.fileId);
      } catch (removeError) {
        setError(
          `No se pudo eliminar la foto pendiente de ImageKit: ${getErrorMessage(removeError)}`,
        );
        return;
      }
    }
    if (photo.previewUrl.startsWith("blob:")) {
      URL.revokeObjectURL(photo.previewUrl);
    }
    publishPhotos(photosRef.current.filter((item) => item.id !== photo.id));
    setError("");
  }

  async function startNewBatch() {
    if (isRunning) return;
    for (const photo of photosRef.current) {
      if (photo.fileId && !photo.productCreated) {
        try {
          await deletePendingImageKitFile(photo.fileId);
        } catch (cleanupError) {
          setError(
            `No se pudo limpiar una foto pendiente de ImageKit: ${getErrorMessage(cleanupError)}`,
          );
          return;
        }
      }
    }
    for (const photo of photosRef.current) {
      if (photo.previewUrl.startsWith("blob:")) {
        URL.revokeObjectURL(photo.previewUrl);
      }
    }
    publishPhotos([]);
    setSettings(createInitialSettings());
    setHasStarted(false);
    setError("");
    setNotice("");
    batchIdRef.current = null;
    baseProductRef.current = null;
  }

  function cancelBatch() {
    cancelRequestedRef.current = true;
    setNotice("Cancelación solicitada; se terminarán las fotos que ya están en proceso.");
  }

  async function updateBatch(batch: RecentBatch) {
    const newPrice = window.prompt(
      `Nuevo precio para los ${batch.count} productos del lote:`,
      String(batch.minPrice),
    );
    if (newPrice === null) return;
    const price = Number(newPrice.trim().replace(",", "."));
    if (!productPriceSchema.safeParse(price).success) {
      setBatchError("El precio debe estar entre Bs 0 y Bs 99.999.999,99 con máximo 2 decimales.");
      return;
    }

    const stockChoice = window
      .prompt(
        "Escribe «disponible» o «agotado» para el stock de todo el lote:",
        batch.inStock === false ? "agotado" : "disponible",
      )
      ?.trim()
      .toLocaleLowerCase();
    if (!stockChoice) return;
    if (stockChoice !== "disponible" && stockChoice !== "agotado") {
      setBatchError("Escribe «disponible» o «agotado» para continuar.");
      return;
    }
    const nextStock = stockChoice === "disponible";
    setIsUpdatingBatch(batch.batchId);
    setBatchError("");
    try {
      await requestBatchApi(batch.batchId, "PUT", {
        price,
        inStock: nextStock,
      });
      setNotice("Se actualizó el precio y la disponibilidad del lote.");
      await loadBatches();
    } catch (updateError) {
      setBatchError(getErrorMessage(updateError));
    } finally {
      setIsUpdatingBatch("");
    }
  }

  async function undoBatch(batch: RecentBatch) {
    const confirmed = window.confirm(
      `Acción irreversible. Se eliminarán los ${batch.count} productos de «${batch.name}» y sus fotos de ImageKit.\n\n¿Deseas deshacer este lote?`,
    );
    if (!confirmed) return;
    const explicitConfirmation = window.prompt(
      `Para confirmar, escribe exactamente: ${batch.batchId}`,
    );
    if (explicitConfirmation !== batch.batchId) {
      setBatchError("No se deshizo el lote: la confirmación no coincidió.");
      return;
    }

    setIsUpdatingBatch(batch.batchId);
    setBatchError("");
    try {
      await requestBatchApi(batch.batchId, "DELETE", {
        confirmBatchId: batch.batchId,
      });
      setNotice(`Se deshizo el lote «${batch.name}».`);
      await loadBatches();
    } catch (undoError) {
      setBatchError(getErrorMessage(undoError));
    } finally {
      setIsUpdatingBatch("");
    }
  }

  const allowedMaterials = getAllowedMaterials(settings);
  const readyCount = photos.filter((photo) => photo.productCreated).length;
  const failedCount = photos.filter((photo) => photo.status === "error").length;
  const pendingCount = photos.filter(
    (photo) => !photo.productCreated && photo.status === "pending",
  ).length;
  const price = parseProductPrice();
  const photoInputAccept = "image/jpeg,image/png,image/webp,image/heic,.jpg,.jpeg,.png,.webp,.heic,.heif";

  return (
    <main className="min-h-screen bg-[#f7f1ed] px-4 py-6 text-darkBrown sm:px-8 sm:py-10">
      <div className="mx-auto max-w-6xl">
        <header className="mb-7">
          <Link
            href="/admin"
            className="mb-3 inline-flex min-h-10 items-center gap-2 text-sm text-warmBrown transition-colors hover:text-darkBrown"
          >
            <ArrowLeft size={16} aria-hidden="true" />
            Volver al admin
          </Link>
          <p className="text-[10px] font-semibold uppercase tracking-[0.24em] text-warmBrown">
            Sarita Joyería y Accesorios
          </p>
          <h1 className="mt-2 font-serif text-3xl sm:text-4xl">
            Carga de productos por lotes
          </h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-warmBrown">
            Crea un producto por foto; todos compartirán nombre, categoría,
            material y precio. Puedes agregar hasta {MAX_BATCH_PHOTOS} fotos por
            lote.
          </p>
        </header>

        {error && (
          <p
            className="mb-4 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800"
            role="alert"
          >
            {error}
          </p>
        )}
        {notice && (
          <p
            className="mb-4 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-900"
            role="status"
          >
            {notice}
          </p>
        )}

        <section className="rounded-3xl border border-darkBrown/10 bg-white p-4 shadow-sm sm:p-7">
          <h2 className="font-serif text-2xl">Datos compartidos del lote</h2>
          <p className="mt-1 text-sm text-warmBrown">
            Las reglas de materiales y campos de categoría son las mismas que
            utiliza el formulario normal y la validación del servidor.
          </p>

          <fieldset disabled={hasStarted || isRunning} className="mt-6">
            <legend className="sr-only">Datos compartidos del lote</legend>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <label className="grid gap-1.5 text-sm font-medium">
                Categoría
                <select
                  required
                  value={settings.category}
                  onChange={(event) => changeCategory(event.currentTarget.value)}
                  className="min-h-11 rounded-xl border border-darkBrown/20 bg-white px-3 text-darkBrown"
                >
                  {productCategories.map((category) => (
                    <option key={category} value={category}>
                      {category}
                    </option>
                  ))}
                </select>
              </label>

              {settings.category === "Dijes" && (
                <label className="grid gap-1.5 text-sm font-medium">
                  Subcategoría (opcional)
                  <select
                    value={settings.subcategory}
                    onChange={(event) =>
                      changeSubcategory(event.currentTarget.value)
                    }
                    className="min-h-11 rounded-xl border border-darkBrown/20 bg-white px-3 text-darkBrown"
                  >
                    <option value="">Sin subcategoría</option>
                    {subcategories.map((subcategory) => (
                      <option key={subcategory} value={subcategory}>
                        {subcategory}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {settings.category === "Varones" && (
                <label className="grid gap-1.5 text-sm font-medium">
                  Tipo de accesorio (obligatorio)
                  <select
                    required
                    value={settings.accessoryType}
                    onChange={(event) =>
                      changeAccessoryType(event.currentTarget.value)
                    }
                    className="min-h-11 rounded-xl border border-darkBrown/20 bg-white px-3 text-darkBrown"
                  >
                    <option value="">Elige un tipo</option>
                    {accessoryTypes.map((type) => (
                      <option key={type} value={type}>
                        {type}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {(settings.category === "Aritos" ||
                settings.category === "Argollas") && (
                <label className="grid gap-1.5 text-sm font-medium">
                  Cierre (opcional)
                  <select
                    value={settings.closureType}
                    onChange={(event) => {
                      const closureType = closureTypes.find(
                        (item) => item === event.currentTarget.value,
                      );
                      setSettings((current) => ({
                        ...current,
                        closureType: closureType ?? "",
                      }));
                    }}
                    className="min-h-11 rounded-xl border border-darkBrown/20 bg-white px-3 text-darkBrown"
                  >
                    <option value="">Sin especificar</option>
                    {closureTypes.map((type) => (
                      <option key={type} value={type}>
                        {type}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <label className="grid gap-1.5 text-sm font-medium">
                Material
                <select
                  required
                  value={settings.material}
                  onChange={(event) => changeMaterial(event.currentTarget.value)}
                  className="min-h-11 rounded-xl border border-darkBrown/20 bg-white px-3 text-darkBrown disabled:bg-darkBrown/5"
                >
                  <option value="">
                    {settings.category === "Varones" && !settings.accessoryType
                      ? "Elige primero el tipo de accesorio"
                      : "Elige un material"}
                  </option>
                  {allowedMaterials.map((material) => (
                    <option key={material} value={material}>
                      {materialLabels[material]}
                    </option>
                  ))}
                </select>
              </label>

              <label className="grid gap-1.5 text-sm font-medium">
                Nombre compartido
                <input
                  required
                  minLength={1}
                  maxLength={150}
                  value={settings.name}
                  onChange={(event) => {
                    const name = event.currentTarget.value;
                    setSettings((current) => ({
                      ...current,
                      name,
                    }));
                  }}
                  className="min-h-11 rounded-xl border border-darkBrown/20 px-3"
                />
              </label>

              <label className="grid gap-1.5 text-sm font-medium">
                Precio (Bs)
                <input
                  required
                  inputMode="decimal"
                  value={settings.price}
                  onChange={(event) => {
                    const price = event.currentTarget.value;
                    setSettings((current) => ({
                      ...current,
                      price,
                    }));
                  }}
                  placeholder="Ej. 125,00"
                  className="min-h-11 rounded-xl border border-darkBrown/20 px-3"
                />
                <span className="text-xs font-normal text-warmBrown">
                  De Bs 0 a Bs 99.999.999,99; máximo 2 decimales.
                </span>
              </label>

              <label className="grid gap-1.5 text-sm font-medium sm:col-span-2 lg:col-span-3">
                Descripción (opcional)
                <textarea
                  maxLength={300}
                  rows={3}
                  value={settings.description}
                  onChange={(event) => {
                    const description = event.currentTarget.value;
                    setSettings((current) => ({
                      ...current,
                      description,
                    }));
                  }}
                  className="rounded-xl border border-darkBrown/20 px-3 py-2"
                />
                <span className="text-right text-xs font-normal text-warmBrown">
                  {settings.description.length}/300
                </span>
              </label>

              <label className="flex min-h-11 items-center gap-3 text-sm font-medium sm:col-span-2 lg:col-span-3">
                <input
                  type="checkbox"
                  checked={settings.inStock}
                  onChange={(event) => {
                    const inStock = event.currentTarget.checked;
                    setSettings((current) => ({
                      ...current,
                      inStock,
                    }));
                  }}
                  className="size-5 accent-[#a77843]"
                />
                Disponible en stock
              </label>
            </div>
          </fieldset>

          <div className="mt-7 border-t border-darkBrown/10 pt-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="font-serif text-2xl">Fotos de cada producto</h2>
                <p className="mt-1 text-sm text-warmBrown">
                  JPEG, PNG, WebP o HEIC. Cada archivo se convertirá y preparará
                  antes de subirlo.
                </p>
              </div>
              <div className="rounded-xl bg-[#f7f1ed] px-3 py-2 text-sm font-semibold">
                {photos.length}/{MAX_BATCH_PHOTOS} fotos
              </div>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept={photoInputAccept}
              multiple
              onChange={handlePhotoSelection}
              className="sr-only"
              aria-label="Elegir fotos del lote"
            />
            <input
              ref={folderInputRef}
              type="file"
              accept={photoInputAccept}
              multiple
              onChange={handlePhotoSelection}
              className="sr-only"
              aria-label="Elegir una carpeta de fotos"
              tabIndex={-1}
            />

            <div
              onDragOver={handleDragOver}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`mt-4 rounded-2xl border-2 border-dashed p-5 text-center transition-colors sm:p-8 ${
                isDragging
                  ? "border-gold bg-gold/10"
                  : "border-darkBrown/20 bg-[#fcfaf8]"
              }`}
            >
              <ImagePlus
                size={32}
                className="mx-auto text-warmBrown"
                aria-hidden="true"
              />
              <p className="mt-2 text-sm font-medium">
                Arrastra tus fotos aquí o selecciónalas desde tu dispositivo.
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  disabled={isRunning || hasStarted || photos.length >= MAX_BATCH_PHOTOS}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex min-h-11 items-center gap-2 rounded-full bg-darkBrown px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-warmBrown disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Upload size={16} aria-hidden="true" />
                  Elegir fotos
                </button>
                <button
                  type="button"
                  disabled={isRunning || hasStarted || photos.length >= MAX_BATCH_PHOTOS}
                  onClick={() => folderInputRef.current?.click()}
                  className="hidden min-h-11 items-center gap-2 rounded-full border border-darkBrown/20 bg-white px-4 py-2 text-sm font-medium transition-colors hover:bg-darkBrown/5 disabled:cursor-not-allowed disabled:opacity-50 sm:inline-flex"
                >
                  <FolderOpen size={16} aria-hidden="true" />
                  Elegir carpeta
                </button>
              </div>
            </div>

            {photos.length > 0 && (
              <>
                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#f7f1ed] px-4 py-3">
                  <p className="text-sm font-semibold">
                    {photos.length} productos: {settings.name || "Nombre pendiente"},{" "}
                    {settings.material
                      ? materialLabels[settings.material]
                      : "material pendiente"}
                    , {price === null ? "precio pendiente" : formatPrice(price)}
                  </p>
                  {hasStarted && (
                    <p className="text-sm font-semibold" aria-live="polite">
                      {readyCount}/{photos.length} creados
                    </p>
                  )}
                </div>

                {hasStarted && (
                  <div
                    className="mt-3 h-2 overflow-hidden rounded-full bg-darkBrown/10"
                    role="progressbar"
                    aria-label="Progreso de creación de productos"
                    aria-valuemin={0}
                    aria-valuemax={photos.length}
                    aria-valuenow={readyCount}
                  >
                    <div
                      className="h-full rounded-full bg-gold transition-[width]"
                      style={{
                        width: `${photos.length ? (readyCount / photos.length) * 100 : 0}%`,
                      }}
                    />
                  </div>
                )}

                <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                  {photos.map((photo) => (
                    <article
                      key={photo.id}
                      className="overflow-hidden rounded-2xl border border-darkBrown/10 bg-white"
                    >
                      <div className="relative aspect-square bg-[#f7f1ed]">
                        <Image
                          src={photo.previewUrl}
                          alt={`Vista previa de ${photo.name}`}
                          fill
                          unoptimized
                          sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 20vw"
                          className="object-cover"
                        />
                        {!isRunning && !photo.productCreated && (
                          <button
                            type="button"
                            onClick={() => void removePhoto(photo)}
                            className="absolute right-2 top-2 inline-flex size-9 items-center justify-center rounded-full bg-white/95 text-darkBrown shadow focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold"
                            aria-label={`Quitar ${photo.name}`}
                          >
                            <Trash2 size={16} aria-hidden="true" />
                          </button>
                        )}
                        {photo.productCreated && (
                          <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-green-700 px-2 py-1 text-xs font-semibold text-white">
                            <Check size={13} aria-hidden="true" />
                            {photo.code ?? "Lista"}
                          </span>
                        )}
                      </div>
                      <div className="p-2.5">
                        <p className="truncate text-xs font-medium" title={photo.name}>
                          {photo.name}
                        </p>
                        <div className="mt-1 flex items-center justify-between gap-2">
                          <span
                            className={`text-xs ${
                              photo.status === "error"
                                ? "font-semibold text-red-700"
                                : photo.productCreated
                                  ? "font-semibold text-green-700"
                                  : "text-warmBrown"
                            }`}
                          >
                            {photo.status === "pending" && "Pendiente"}
                            {photo.status === "uploading" && "Subiendo…"}
                            {photo.status === "ready" && "Lista"}
                            {photo.status === "done" && "Lista"}
                            {photo.status === "error" && "Error"}
                          </span>
                          <span className="text-[10px] text-warmBrown">
                            {(photo.size / 1024 / 1024).toFixed(1)} MB
                          </span>
                        </div>
                        {photo.error && (
                          <p className="mt-1 line-clamp-3 text-xs text-red-700">
                            {photo.error}
                          </p>
                        )}
                      </div>
                    </article>
                  ))}
                </div>

                <div className="mt-6 flex flex-wrap gap-3">
                  {!hasStarted && (
                    <button
                      type="button"
                      onClick={handleStartBatch}
                      disabled={photos.length === 0 || isRunning}
                      className="inline-flex min-h-12 items-center gap-2 rounded-full bg-darkBrown px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-warmBrown disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Upload size={17} aria-hidden="true" />
                      Confirmar y crear lote
                    </button>
                  )}
                  {isRunning && (
                    <button
                      type="button"
                      onClick={cancelBatch}
                      className="inline-flex min-h-12 items-center gap-2 rounded-full border border-red-300 bg-white px-5 py-3 text-sm font-semibold text-red-800"
                    >
                      <X size={17} aria-hidden="true" />
                      Cancelar lote
                    </button>
                  )}
                  {!isRunning && hasStarted && pendingCount > 0 && (
                    <button
                      type="button"
                      onClick={handleContinueBatch}
                      className="inline-flex min-h-12 items-center gap-2 rounded-full bg-darkBrown px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-warmBrown"
                    >
                      <Upload size={17} aria-hidden="true" />
                      Continuar lote ({pendingCount})
                    </button>
                  )}
                  {!isRunning && hasStarted && failedCount > 0 && (
                    <button
                      type="button"
                      onClick={handleRetryFailed}
                      className="inline-flex min-h-12 items-center gap-2 rounded-full border border-gold/60 bg-white px-5 py-3 text-sm font-semibold text-darkBrown transition-colors hover:bg-gold/10"
                    >
                      <RotateCcw size={17} aria-hidden="true" />
                      Reintentar fallidas ({failedCount})
                    </button>
                  )}
                  {!isRunning && hasStarted && pendingCount === 0 && failedCount === 0 && (
                    <button
                      type="button"
                      onClick={() => void startNewBatch()}
                      className="inline-flex min-h-12 items-center gap-2 rounded-full border border-darkBrown/20 bg-white px-5 py-3 text-sm font-semibold transition-colors hover:bg-darkBrown/5"
                    >
                      <ImagePlus size={17} aria-hidden="true" />
                      Preparar otro lote
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </section>

        <section className="mt-8 rounded-3xl border border-darkBrown/10 bg-white p-4 shadow-sm sm:p-7">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="font-serif text-2xl">Lotes recientes</h2>
              <p className="mt-1 text-sm text-warmBrown">
                Actualiza el precio y stock o deshaz un lote completo.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setBatchError("");
                setIsLoadingBatches(true);
                void loadBatches();
              }}
              disabled={isLoadingBatches}
              className="min-h-10 rounded-full border border-darkBrown/20 px-4 text-sm font-medium hover:bg-darkBrown/5 disabled:opacity-50"
            >
              {isLoadingBatches ? "Actualizando…" : "Actualizar"}
            </button>
          </div>

          {batchError && (
            <p className="mt-4 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800" role="alert">
              {batchError}
            </p>
          )}
          {isLoadingBatches ? (
            <p className="mt-5 flex items-center gap-2 text-sm text-warmBrown">
              <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
              Cargando lotes…
            </p>
          ) : batches.length === 0 ? (
            <p className="mt-5 rounded-xl bg-[#fcfaf8] px-4 py-5 text-sm text-warmBrown">
              Todavía no hay lotes registrados.
            </p>
          ) : (
            <ul className="mt-5 divide-y divide-darkBrown/10">
              {batches.map((batch) => (
                <li
                  key={batch.batchId}
                  className="flex flex-col gap-3 py-4 first:pt-0 md:flex-row md:items-center md:justify-between"
                >
                  <div className="min-w-0">
                    <p className="font-semibold">
                      {batch.name} · {batch.category}
                    </p>
                    <p className="mt-1 text-sm text-warmBrown">
                      {new Date(batch.createdAt).toLocaleString("es-BO")} ·{" "}
                      {batch.count} producto(s) ·{" "}
                      {batch.minPrice === batch.maxPrice
                        ? formatPrice(batch.minPrice)
                        : `${formatPrice(batch.minPrice)} – ${formatPrice(batch.maxPrice)}`}
                      {" · "}
                      {batch.inStock === null
                        ? "Stock mixto"
                        : batch.inStock
                          ? "Disponible"
                          : "Agotado"}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={Boolean(isUpdatingBatch)}
                      onClick={() => void updateBatch(batch)}
                      className="min-h-10 rounded-full border border-darkBrown/20 px-4 text-sm font-medium transition-colors hover:bg-darkBrown/5 disabled:opacity-50"
                    >
                      {isUpdatingBatch === batch.batchId
                        ? "Actualizando…"
                        : "Cambiar precio / disponibilidad"}
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(isUpdatingBatch)}
                      onClick={() => void undoBatch(batch)}
                      className="min-h-10 rounded-full border border-red-300 px-4 text-sm font-medium text-red-800 transition-colors hover:bg-red-50 disabled:opacity-50"
                    >
                      {isUpdatingBatch === batch.batchId
                        ? "Procesando…"
                        : "Deshacer lote"}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}
