import { isAdminRequest } from "@/lib/admin-auth";
import { getRecentProductBatches } from "@/lib/product-repository";

export async function GET(request: Request) {
  if (!(await isAdminRequest(request))) {
    return Response.json({ error: "No autorizado." }, { status: 401 });
  }

  try {
    const batches = await getRecentProductBatches(50);
    return Response.json({ batches });
  } catch {
    console.error("No se pudieron consultar los lotes recientes.");
    return Response.json(
      { error: "No se pudieron cargar los lotes recientes." },
      { status: 500 },
    );
  }
}
