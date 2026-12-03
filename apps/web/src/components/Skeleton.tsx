import { useEffect, useState } from "react";

interface SkeletonProps {
  className?: string;
  loading?: boolean;
  children?: React.ReactNode;
}

export function Skeleton({ className = "", loading = true, children }: SkeletonProps) {
  const [isLoading, setIsLoading] = useState(loading);

  useEffect(() => {
    setIsLoading(loading);
  }, [loading]);

  if (!isLoading && children) {
    return <div className={className}>{children}</div>;
  }

  return (
    <div
      className={`skeleton ${className}`}
      aria-hidden={isLoading}
      aria-busy={isLoading}
    />
  );
}
