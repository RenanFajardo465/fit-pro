import { z } from "zod";

export const createStudentSchema = z.object({
  display_name: z.string().trim().min(2, "Informe o nome do aluno").max(80, "Nome muito longo"),
  email: z.string().trim().toLowerCase().email("E-mail inválido"),
});

export type CreateStudentFormValues = z.infer<typeof createStudentSchema>;

export const redeemInviteSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{8}$/, "O código tem 8 letras/números"),
});

export const changePasswordSchema = z
  .object({
    password: z.string().min(8, "A senha precisa ter pelo menos 8 caracteres"),
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, { message: "As senhas não conferem", path: ["confirm"] });
