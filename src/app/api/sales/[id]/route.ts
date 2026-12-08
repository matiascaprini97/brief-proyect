import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { saveUploadedFile } from "@/lib/upload"

interface Params {
    params: Promise<{ id: string }>
}

function parseDateValue(rawDate: string): Date | null {
    const trimmed = rawDate.trim()
    if (!trimmed) return null

    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        const parsed = new Date(`${trimmed}T12:00:00.000Z`)
        return Number.isNaN(parsed.getTime()) ? null : parsed
    }

    const fallback = new Date(trimmed)
    return Number.isNaN(fallback.getTime()) ? null : fallback
}

// ==========================================
// PUT: Actualizar una venta existente (sin enviar emails)
// Soporta FormData (para adjuntar/reemplazar PDFs) y JSON
// ==========================================
export async function PUT(req: Request, { params }: Params) {
    try {
        const { id } = await params
        const contentType = req.headers.get("content-type") || ""

        let createdAtRaw: string | undefined
        let productId: string | undefined
        let userId: string | undefined
        let invoiceUrl: string | null | undefined
        let warrantyUrl: string | null | undefined
        let syncSpareDates = false

        if (contentType.includes("multipart/form-data")) {
            const formData = await req.formData()

            const rawCreatedAt = formData.get("createdAt")
            if (typeof rawCreatedAt === "string" && rawCreatedAt.trim()) {
                createdAtRaw = rawCreatedAt
            }

            const rawProductId = formData.get("productId")
            if (typeof rawProductId === "string" && rawProductId.trim()) {
                productId = rawProductId.trim()
            }

            const rawUserId = formData.get("userId")
            if (typeof rawUserId === "string" && rawUserId.trim()) {
                userId = rawUserId.trim()
            }

            const rawSyncSpares = formData.get("syncSpareDates")
            if (rawSyncSpares === "true") {
                syncSpareDates = true
            }

            const clearInvoice = formData.get("clearInvoice") === "true"
            const clearWarranty = formData.get("clearWarranty") === "true"

            const invoiceFile = formData.get("invoice") as File | null
            const warrantyFile = formData.get("warranty") as File | null

            if (invoiceFile && invoiceFile.size > 0) {
                invoiceUrl = await saveUploadedFile(invoiceFile, "uploads/invoices")
            } else if (clearInvoice) {
                invoiceUrl = null
            }

            if (warrantyFile && warrantyFile.size > 0) {
                warrantyUrl = await saveUploadedFile(warrantyFile, "uploads/warranties")
            } else if (clearWarranty) {
                warrantyUrl = null
            }
        } else {
            const body = await req.json()
            createdAtRaw = body.createdAt
            productId = body.productId
            userId = body.userId
            invoiceUrl = body.invoiceUrl
            warrantyUrl = body.warrantyUrl
            syncSpareDates = Boolean(body.syncSpareDates)
        }

        const existingSale = await prisma.sale.findUnique({
            where: { id },
        })

        if (!existingSale) {
            return NextResponse.json(
                { error: "La venta solicitada no existe." },
                { status: 404 }
            )
        }

        const parsedDate = createdAtRaw ? parseDateValue(createdAtRaw) : null
        if (createdAtRaw && !parsedDate) {
            return NextResponse.json(
                { error: "La fecha ingresada no es válida." },
                { status: 400 }
            )
        }

        const updatedSale = await prisma.$transaction(async (tx) => {
            const sale = await tx.sale.update({
                where: { id },
                data: {
                    ...(parsedDate && { createdAt: parsedDate }),
                    ...(productId && { productId }),
                    ...(userId && { userId }),
                    ...(invoiceUrl !== undefined && { invoiceUrl }),
                    ...(warrantyUrl !== undefined && { warrantyUrl }),
                },
                include: {
                    user: {
                        select: {
                            id: true,
                            username: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                            phoneNumber: true,
                        },
                    },
                    product: true,
                    trackedSpareParts: true,
                },
            })

            if (parsedDate && syncSpareDates) {
                await tx.trackedSparePart.updateMany({
                    where: { saleId: id },
                    data: { installedAt: parsedDate },
                })

                return tx.sale.findUnique({
                    where: { id },
                    include: {
                        user: {
                            select: {
                                id: true,
                                username: true,
                                email: true,
                                firstName: true,
                                lastName: true,
                                phoneNumber: true,
                            },
                        },
                        product: true,
                        trackedSpareParts: true,
                    },
                })
            }

            return sale
        })

        return NextResponse.json(updatedSale)
    } catch (error: any) {
        console.error("Error al actualizar la venta:", error)
        return NextResponse.json(
            { error: "Ocurrió un error al intentar actualizar la venta." },
            { status: 500 }
        )
    }
}

// ==========================================
// DELETE: Eliminar una venta y sus repuestos
// ==========================================
export async function DELETE(req: Request, { params }: Params) {
    try {
        const { id } = await params

        const existingSale = await prisma.sale.findUnique({
            where: { id },
        })

        if (!existingSale) {
            return NextResponse.json(
                { error: "La venta no fue encontrada." },
                { status: 404 }
            )
        }

        await prisma.$transaction([
            prisma.trackedSparePart.deleteMany({
                where: { saleId: id },
            }),
            prisma.sale.delete({
                where: { id },
            }),
        ])

        return NextResponse.json({
            message: "Venta y sus componentes en seguimiento eliminados correctamente.",
        })
    } catch (error: any) {
        console.error("Error al eliminar la venta:", error)
        return NextResponse.json(
            { error: "Error al eliminar la transacción." },
            { status: 500 }
        )
    }
}