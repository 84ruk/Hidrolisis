import { registerDecorator, ValidationArguments, ValidationOptions } from 'class-validator';

/**
 * Valida que el valor del campo decorado sea estrictamente menor que el campo `property`.
 * Si el campo de referencia es undefined (en DTOs de actualización parcial), la validación
 * se omite — la comparación no puede realizarse sin ambos valores.
 */
export function IsLessThan(property: string, validationOptions?: ValidationOptions) {
  return (object: object, propertyName: string) => {
    registerDecorator({
      name: 'isLessThan',
      target: (object as { constructor: Function }).constructor,
      propertyName,
      constraints: [property],
      options: {
        message: `${propertyName} must be less than ${property}`,
        ...validationOptions,
      },
      validator: {
        validate(value: unknown, args: ValidationArguments) {
          const [relatedPropertyName] = args.constraints as [string];
          const relatedValue = (args.object as Record<string, unknown>)[relatedPropertyName];
          if (relatedValue === undefined || relatedValue === null) return true;
          if (typeof value !== 'number' || typeof relatedValue !== 'number') return false;
          return value < relatedValue;
        },
      },
    });
  };
}
