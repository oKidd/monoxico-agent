import * as React from 'react';
import * as SelectPrimitive from '@radix-ui/react-select';
import * as CheckboxPrimitive from '@radix-ui/react-checkbox';
import * as SliderPrimitive from '@radix-ui/react-slider';
import { Check, ChevronDown } from 'lucide-react';

// Componentes locales al estilo shadcn/ui: composición sencilla y tema propio.
export const Card = React.forwardRef<HTMLElement, React.HTMLAttributes<HTMLElement>>(function Card({ className = '', ...props }, ref) {
  return <article ref={ref} className={`ui-card ${className}`} {...props} />;
});

export const Button = React.forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement>>(function Button({ className = '', ...props }, ref) {
  return <button ref={ref} className={`ui-button ${className}`} {...props} />;
});

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input({ className = '', ...props }, ref) {
  return <input ref={ref} className={`ui-input ${className}`} {...props} />;
});

export const Checkbox = React.forwardRef<React.ElementRef<typeof CheckboxPrimitive.Root>, React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>>(function Checkbox({ className = '', ...props }, ref) {
  return <CheckboxPrimitive.Root ref={ref} className={`ui-checkbox ${className}`} {...props}>
    <CheckboxPrimitive.Indicator className="ui-checkbox-indicator"><Check size={12} strokeWidth={3} /></CheckboxPrimitive.Indicator>
  </CheckboxPrimitive.Root>;
});

export function Switch({ checked, onCheckedChange, className = '', ...props }: Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onChange'> & { checked: boolean; onCheckedChange: (checked: boolean) => void }) {
  return <button type="button" role="switch" aria-checked={checked} className={`ui-switch${checked ? ' is-checked' : ''} ${className}`} onClick={() => onCheckedChange(!checked)} {...props}>
    <span className="ui-switch-thumb" />
  </button>;
}

export function Slider({ min = 0, max = 100, value, onValueChange, onValueCommit, ariaLabel }: { min?: number; max?: number; value: number; onValueChange: (value: number) => void; onValueCommit?: (value: number) => void; ariaLabel: string }) {
  return <SliderPrimitive.Root className="ui-slider" min={min} max={max} value={[value]} onValueChange={values => onValueChange(values[0])} onValueCommit={values => onValueCommit?.(values[0])} aria-label={ariaLabel}>
    <SliderPrimitive.Track className="ui-slider-track"><SliderPrimitive.Range className="ui-slider-range" /></SliderPrimitive.Track>
    <SliderPrimitive.Thumb className="ui-slider-thumb" aria-label={ariaLabel} />
  </SliderPrimitive.Root>;
}

export function Select({ value, onValueChange, options, ariaLabel }: { value: string; onValueChange: (value: string) => void; options: { value: string; label: string }[]; ariaLabel: string }) {
  return <SelectPrimitive.Root value={value} onValueChange={onValueChange}>
    <SelectPrimitive.Trigger className="ui-select-trigger" aria-label={ariaLabel}>
      <SelectPrimitive.Value placeholder="Selecciona una opción" />
      <SelectPrimitive.Icon><ChevronDown size={14} /></SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content className="ui-select-content" position="popper" sideOffset={4}>
        <SelectPrimitive.Viewport>
          {options.map(option => <SelectPrimitive.Item key={option.value} value={option.value} className="ui-select-item">
            <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
            <SelectPrimitive.ItemIndicator><Check size={14} /></SelectPrimitive.ItemIndicator>
          </SelectPrimitive.Item>)}
        </SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  </SelectPrimitive.Root>;
}
