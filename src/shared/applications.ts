import { z } from 'zod';
import { formField } from './answers.js';

export const applicationProfile = z.object({
  firstName: z.string().trim().max(200).default(''),
  lastName: z.string().trim().max(200).default(''),
  email: z.union([z.email(), z.literal('')]).default(''),
  phone: z.string().trim().max(100).default(''),
  linkedin: z.union([z.url(), z.literal('')]).default(''),
  website: z.union([z.url(), z.literal('')]).default(''),
  location: z.string().trim().max(300).default(''),
});
export type ApplicationProfile = z.infer<typeof applicationProfile>;
export const boundField = formField.extend({
  kind: z.enum([
    'text',
    'select',
    'radio',
    'checkbox',
    'file',
    'combobox',
    'unsupported',
  ]),
  accept: z.string().max(500).default(''),
});
export const formSnapshot = z.object({
  url: z.url().max(4000),
  text: z.string().min(1).max(150000),
  fields: z.array(boundField).min(1).max(200),
});
export type FormSnapshot = z.infer<typeof formSnapshot>;
export const documentInput = z.object({
  filename: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^/\\\x00-\x1f]+$/),
  mimeType: z.enum([
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain',
  ]),
  base64: z.string().min(1).max(8_000_000),
});
