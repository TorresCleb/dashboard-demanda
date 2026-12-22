'use client'

import { Fragment } from 'react'

const URL_REGEX = /(https?:\/\/[^\s<>]+)/g

interface LinkifiedTextProps {
  text: string
  className?: string
}

export function LinkifiedText({ text, className }: LinkifiedTextProps) {
  const parts = text.split(URL_REGEX)

  return (
    <span className={className}>
      {parts.map((part, index) => {
        if (/^https?:\/\/[^\s<>]+$/i.test(part)) {
          return (
            <a
              key={index}
              href={part}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary underline underline-offset-2 hover:opacity-80 break-all"
              onClick={(e) => e.stopPropagation()}
            >
              {part}
            </a>
          )
        }
        return <Fragment key={index}>{part}</Fragment>
      })}
    </span>
  )
}
